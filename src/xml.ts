import { ParseError } from "./types.ts";

export interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number(entity.slice(1)));
    return ENTITIES[entity] ?? whole;
  });
}

/**
 * Small XML reader for data documents: elements, attributes, text, CDATA.
 * Namespace prefixes are dropped from names. No DTD, no external entity.
 */
export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: "#document", attributes: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const token =
    /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const match of source.matchAll(token)) {
    const current = stack[stack.length - 1] as XmlNode;
    const [, cdata, closing, opening, attributes, selfClosing, text] = match;
    if (cdata !== undefined) current.text += cdata;
    else if (text !== undefined) current.text += unescapeXml(text);
    else if (closing !== undefined) {
      if (stack.length === 1 || local(closing) !== current.name) {
        throw new ParseError(`unexpected closing tag </${closing}>`);
      }
      current.text = current.text.trim();
      stack.pop();
    } else if (opening !== undefined) {
      const node: XmlNode = { name: local(opening), attributes: {}, children: [], text: "" };
      for (const attribute of (attributes ?? "").matchAll(
        /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      )) {
        node.attributes[local(attribute[1] as string)] = unescapeXml(
          attribute[2] ?? attribute[3] ?? "",
        );
      }
      current.children.push(node);
      if (selfClosing !== "/") stack.push(node);
    }
  }
  if (stack.length !== 1)
    throw new ParseError(`unclosed tag <${(stack[stack.length - 1] as XmlNode).name}>`);
  return root;
}

function local(name: string): string {
  return name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
}

/** First descendant reached by following child names, or undefined. */
export function find(node: XmlNode | undefined, ...path: string[]): XmlNode | undefined {
  let current = node;
  for (const name of path) {
    current = current?.children.find((child) => child.name === name);
  }
  return current;
}

export function findAll(node: XmlNode | undefined, name: string): XmlNode[] {
  return node?.children.filter((child) => child.name === name) ?? [];
}

export function textOf(node: XmlNode | undefined, ...path: string[]): string | undefined {
  const text = find(node, ...path)?.text;
  return text === undefined || text === "" ? undefined : text;
}
