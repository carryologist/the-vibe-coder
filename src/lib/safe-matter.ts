import { parseDocument, stringify } from "yaml";

// Keep frontmatter a data format at every boundary, including model output.
// gray-matter auto-detects ---javascript and evaluates that engine before callers
// can validate its result. This parser never dispatches to executable engines.
const MAX_FRONTMATTER_LENGTH = 256 * 1024;

export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrontmatterError";
  }
}

export interface ParsedMatter {
  // YAML fields remain dynamically shaped, as in the previous parser. Domain
  // schemas validate specific metadata separately; the parser enforces data-only YAML.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
  content: string;
}

function parseMatter(source: string): ParsedMatter {
  const input = source.replace(/^\uFEFF/, "");
  if (!input.startsWith("---")) return { data: {}, content: input };
  const opening = /^---\r?\n/.exec(input);
  if (!opening) throw new FrontmatterError("Only plain YAML frontmatter is supported");

  const rest = input.slice(opening[0].length);
  const closing = /^---(?:\r?\n|$)/m.exec(rest);
  if (!closing) throw new FrontmatterError("Unclosed YAML frontmatter");
  const yaml = rest.slice(0, closing.index);
  if (yaml.length > MAX_FRONTMATTER_LENGTH) {
    throw new FrontmatterError("Frontmatter is too large");
  }
  try {
    const document = parseDocument(yaml, { schema: "core", version: "1.2", uniqueKeys: true });
    if (document.errors.length || document.warnings.length) {
      throw new Error("Invalid YAML or unsupported YAML tag");
    }
    const data = document.toJS({ maxAliasCount: 50 }) ?? {};
    if (typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Frontmatter must be a mapping");
    }
    return { data, content: rest.slice(closing.index + closing[0].length) };
  } catch {
    throw new FrontmatterError("Invalid data-only YAML frontmatter");
  }
}

function stringifyMatter(content: string, data: ParsedMatter["data"]): string {
  // The YAML 1.1 serializer quotes date-like strings for compatibility with
  // external editorial tooling. Parsing always uses the data-only core schema.
  const header = stringify(data, { schema: "yaml-1.1", lineWidth: 0, singleQuote: true });
  return `---\n${header}---\n${content}`;
}

const matter = Object.assign(parseMatter, { stringify: stringifyMatter });
export default matter;
