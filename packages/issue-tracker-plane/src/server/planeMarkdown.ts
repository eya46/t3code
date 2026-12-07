import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { parsePlaneWorkspaceAssetUrl } from "../shared/issueUrl.ts";

type Child = DefaultTreeAdapterTypes.ChildNode;
const escape = (value: string) => value.replace(/[\\`*_{}[\]<>#]/gu, "\\$&");
const block = (value: string) => `\n\n${value.trim()}\n\n`;

type MarkdownOptions = { origin: string; importedImage: (source: URL) => string | null };

function children(node: DefaultTreeAdapterTypes.Element, options: MarkdownOptions, depth: number) {
  return node.childNodes.map((child) => markdown(child, options, depth + 1)).join("");
}

function markdown(node: Child, options: MarkdownOptions, depth: number): string {
  const { origin } = options;
  if (depth > 64) return "";
  if ("value" in node) return escape(node.value.replace(/\s+/gu, " "));
  if (!("tagName" in node)) return "";
  if (["script", "style", "object", "iframe", "video", "audio", "svg"].includes(node.tagName))
    return "";
  const attr = (name: string) => node.attrs.find((entry) => entry.name === name)?.value;
  const content = children(node, options, depth);
  switch (node.tagName) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return block(`${"#".repeat(Number(node.tagName[1]))} ${content.trim()}`);
    case "p":
    case "div":
    case "section":
    case "table":
    case "tr":
      return block(content);
    case "td":
    case "th":
      return `${content.trim()} `;
    case "br":
      return "\n";
    case "strong":
    case "b":
      return `**${content.trim()}**`;
    case "em":
    case "i":
      return `*${content.trim()}*`;
    case "blockquote":
      return block(
        content
          .trim()
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n"),
      );
    case "ul":
    case "ol": {
      const rows = node.childNodes.filter(
        (child): child is DefaultTreeAdapterTypes.Element =>
          "tagName" in child && child.tagName === "li",
      );
      return block(
        rows
          .map((item, index) => {
            const marker = node.tagName === "ol" ? `${index + 1}. ` : "- ";
            return (
              marker +
              children(item, options, depth + 1)
                .trim()
                .replace(/\n(?!\n)/gu, `\n${" ".repeat(marker.length)}`)
            );
          })
          .join("\n"),
      );
    }
    case "code":
    case "pre": {
      const raw = node.childNodes
        .flatMap((child) =>
          "value" in child
            ? [child.value]
            : "tagName" in child && child.tagName === "code"
              ? child.childNodes.flatMap((text) => ("value" in text ? [text.value] : []))
              : [],
        )
        .join("");
      let size = node.tagName === "pre" ? 3 : 1;
      for (const run of raw.matchAll(/`+/gu)) size = Math.max(size, run[0].length + 1);
      const fence = "`".repeat(size);
      return node.tagName === "pre"
        ? block(`${fence}\n${raw.trimEnd()}\n${fence}`)
        : `${fence} ${raw} ${fence}`;
    }
    case "img": {
      const alt = escape(attr("alt") || "Image");
      const src = attr("src");
      const url = src === undefined ? null : URL.parse(src, origin);
      if (!url || url.username || url.password) return alt;
      const imported = options.importedImage(url);
      if (imported !== null) return `![${alt}](<${imported}>)`;
      if (url.protocol !== "https:") return alt;
      const target = url.href.replace(/[<>]/gu, (char) => encodeURIComponent(char));
      const inline = url.origin === origin && parsePlaneWorkspaceAssetUrl(url) !== null;
      return `${inline ? "!" : ""}[${alt}](<${target}>)`;
    }
    case "a": {
      const href = attr("href");
      const url = href === undefined ? null : URL.parse(href, origin);
      return url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
        ? `[${content.trim() || escape(url.hostname)}](<${url.href.replace(/[<>]/gu, (char) => encodeURIComponent(char))}>)`
        : content;
    }
    default:
      return content;
  }
}

export function planeMarkdown(html: string, options: MarkdownOptions): string {
  return parseFragment(html, { scriptingEnabled: false })
    .childNodes.map((node) => markdown(node, options, 0))
    .join("")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
