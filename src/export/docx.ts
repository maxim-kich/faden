// Manuscript → Word (.docx), written directly as WordprocessingML. Headings
// use Word's own heading styles, so the navigation pane and a table of
// contents work; lists use real Word numbering.
import type { Token } from "marked";
import { resolveDocumentLink } from "../documentLinks";
import type { WritingDoc } from "../types";
import { escapeXml } from "./html";
import { loadImages, type LoadedImage } from "./images";
import {
  decodeEntities,
  imageSources,
  resolveLink,
  showsTitle,
  wikilinkText,
  type Manuscript,
} from "./manuscript";
import { zip } from "./zip";

const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const DRAWING_NS = `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

type Style = {
  font: string;
  size: number; // half-points
  line: number; // 240 = single
  after: number; // twips after a paragraph
  indent: number; // first-line indent, twips
};
const MODERN: Style = {
  font: "Georgia",
  size: 22,
  line: 300,
  after: 160,
  indent: 0,
};
// Standard manuscript format: what agents and editors ask for.
const MANUSCRIPT: Style = {
  font: "Times New Roman",
  size: 24,
  line: 480,
  after: 0,
  indent: 720,
};

type Run = {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: boolean;
};
type Para = {
  style?: string;
  numId?: number;
  level?: number;
  /** Left indent in twips, for quotes and paragraphs inside lists. */
  left?: number;
  center?: boolean;
  pageBreak?: boolean;
  noIndent?: boolean;
};

class Writer {
  body: string[] = [];
  rels: string[] = [];
  media: { name: string; data: Uint8Array }[] = [];
  nums: string[] = [];
  private nextRel = 10;
  private nextId = 1;
  private pendingBookmark: string | null = null;
  private pendingBreak = false;
  constructor(
    readonly m: Manuscript,
    readonly docs: WritingDoc[],
    readonly images: Map<string, LoadedImage | null>,
    readonly style: Style,
    readonly contentWidth: number,
  ) {}

  rel(type: string, target: string, external = false) {
    const id = `rId${this.nextRel++}`;
    this.rels.push(
      `<Relationship Id="${id}" Type="${REL}/${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ""}/>`,
    );
    return id;
  }

  /** Marks where the next paragraph starts a chapter. */
  startChapter(anchor: string, pageBreak: boolean) {
    this.pendingBookmark = anchor;
    this.pendingBreak = pageBreak;
  }

  paragraph(content: string, p: Para = {}) {
    const props: string[] = [];
    if (p.style) props.push(`<w:pStyle w:val="${p.style}"/>`);
    if (p.pageBreak || this.pendingBreak) props.push("<w:pageBreakBefore/>");
    if (p.numId)
      props.push(
        `<w:numPr><w:ilvl w:val="${p.level ?? 0}"/><w:numId w:val="${p.numId}"/></w:numPr>`,
      );
    if (p.left !== undefined || p.noIndent)
      props.push(
        `<w:ind w:left="${p.left ?? 0}"${p.numId ? "" : ' w:firstLine="0"'}/>`,
      );
    if (p.center) props.push('<w:jc w:val="center"/>');
    let bookmark = "";
    if (this.pendingBookmark) {
      const id = this.nextId++;
      bookmark = `<w:bookmarkStart w:id="${id}" w:name="${this.pendingBookmark}"/><w:bookmarkEnd w:id="${id}"/>`;
      this.pendingBookmark = null;
    }
    this.pendingBreak = false;
    this.body.push(
      `<w:p>${props.length ? `<w:pPr>${props.join("")}</w:pPr>` : ""}${bookmark}${content}</w:p>`,
    );
  }

  text(value: string, run: Run = {}) {
    const props: string[] = [];
    if (run.link) props.push('<w:rStyle w:val="Hyperlink"/>');
    else if (run.code) props.push('<w:rStyle w:val="CodeChar"/>');
    if (run.bold) props.push("<w:b/>");
    if (run.italic) props.push("<w:i/>");
    if (run.strike) props.push("<w:strike/>");
    const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
    // Soft line breaks in Markdown are spaces; tabs are Word tabs.
    return escapeXml(value.replace(/\n/g, " "))
      .split("\t")
      .map((part) =>
        part ? `<w:r>${rPr}<w:t xml:space="preserve">${part}</w:t></w:r>` : "",
      )
      .join(`<w:r>${rPr}<w:tab/></w:r>`);
  }

  picture(image: LoadedImage, alt: string) {
    const id = this.rel(
      "image",
      `media/image${this.media.length + 1}.${image.extension}`,
    );
    this.media.push({
      name: `word/media/image${this.media.length + 1}.${image.extension}`,
      data: image.bytes,
    });
    // 96 pixels to the inch, scaled down to fit the page.
    const emu = 9525;
    const maxWidth = this.contentWidth * 635;
    const maxHeight = 8 * 914400;
    const scale = Math.min(
      1,
      maxWidth / (image.width * emu),
      maxHeight / (image.height * emu),
    );
    const cx = Math.round(image.width * emu * scale);
    const cy = Math.round(image.height * emu * scale);
    const n = this.nextId++;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}" descr="${escapeXml(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}" descr="${escapeXml(alt)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  hyperlink(href: string, from: WritingDoc, inner: (link: boolean) => string) {
    const target = resolveLink(this.m, href, from, this.docs);
    if (target.kind === "text") return inner(false);
    const content = inner(true);
    if (target.kind === "chapter")
      return `<w:hyperlink w:anchor="${this.m.chapters[target.index].anchor}">${content}</w:hyperlink>`;
    return `<w:hyperlink r:id="${this.rel("hyperlink", target.href, true)}">${content}</w:hyperlink>`;
  }

  inline(tokens: Token[] | undefined, from: WritingDoc, run: Run = {}): string {
    return (tokens ?? [])
      .map((token: any): string => {
        switch (token.type) {
          case "strong":
            return this.inline(token.tokens, from, { ...run, bold: true });
          case "em":
            return this.inline(token.tokens, from, { ...run, italic: true });
          case "del":
            return this.inline(token.tokens, from, { ...run, strike: true });
          case "codespan":
            return this.text(decodeEntities(token.text), {
              ...run,
              code: true,
            });
          case "br":
            return "<w:r><w:br/></w:r>";
          case "link":
            return this.hyperlink(token.href, from, (link) =>
              this.inline(token.tokens, from, { ...run, link }),
            );
          case "wikilink": {
            const target = resolveDocumentLink(token.target, from, this.docs);
            return this.hyperlink(token.target, from, (link) =>
              this.text(wikilinkText(token, target), { ...run, link }),
            );
          }
          case "image": {
            const image = this.images.get(token.href);
            if (image) return this.picture(image, token.text || "");
            return token.text
              ? this.text(decodeEntities(token.text), { ...run, italic: true })
              : "";
          }
          case "escape":
            return this.text(token.text, run);
          case "html":
            return /^<br\s*\/?>$/i.test(token.raw.trim())
              ? "<w:r><w:br/></w:r>"
              : this.text(token.raw, run);
          case "checkbox":
            return "";
          default:
            return token.tokens
              ? this.inline(token.tokens, from, run)
              : this.text(decodeEntities(token.text ?? token.raw ?? ""), run);
        }
      })
      .join("");
  }

  blocks(
    tokens: Token[],
    from: WritingDoc,
    context: { quote: number; list: number; listIndent: number },
  ) {
    const left = context.quote * 720 + context.listIndent;
    const base: Para = {
      ...(context.quote ? { style: "Quote" } : {}),
      ...(left ? { left } : {}),
    };
    for (const token of tokens as any[]) {
      switch (token.type) {
        case "space":
        case "def":
          break;
        case "heading":
          this.paragraph(this.inline(token.tokens, from), {
            style: `Heading${token.depth}`,
          });
          break;
        case "paragraph":
        case "text": {
          const only = token.tokens?.filter(
            (t: any) => t.type !== "text" || t.text.trim(),
          );
          const figure = only?.length === 1 && only[0].type === "image";
          this.paragraph(
            token.tokens
              ? this.inline(token.tokens, from)
              : this.text(decodeEntities(token.text)),
            figure ? { ...base, center: true, noIndent: true } : base,
          );
          break;
        }
        case "code":
          this.paragraph(
            token.text
              .split("\n")
              .map((line: string) => this.text(line))
              .join("<w:r><w:br/></w:r>"),
            { ...base, style: "Code" },
          );
          break;
        case "blockquote":
          this.blocks(token.tokens, from, {
            ...context,
            quote: context.quote + 1,
          });
          break;
        case "hr":
          this.paragraph(
            this.text(this.style === MANUSCRIPT ? "#" : "*  *  *"),
            { style: "SceneBreak" },
          );
          break;
        case "list":
          this.list(token, from, context);
          break;
        case "table":
          this.table(token, from);
          break;
        case "html":
          if (token.text.trim()) this.paragraph(this.text(token.text), base);
          break;
        default:
          if (token.tokens)
            this.paragraph(this.inline(token.tokens, from), base);
          else if (token.text) this.paragraph(this.text(token.text), base);
      }
    }
  }

  list(
    token: any,
    from: WritingDoc,
    context: { quote: number; list: number; listIndent: number },
  ) {
    const level = Math.min(context.list, 8);
    let numId = 1; // the shared bullet list
    if (token.ordered) {
      // Every numbered list counts from its own start.
      numId = this.nums.length + 2;
      const start = Number(token.start) || 1;
      this.nums.push(
        `<w:num w:numId="${numId}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
      );
    }
    const indent = context.quote * 720 + 720 * (level + 1);
    for (const item of token.items) {
      let first = true;
      const box = item.task ? (item.checked ? "☑ " : "☐ ") : "";
      for (const child of item.tokens as any[]) {
        if (child.type === "checkbox" || child.type === "space") continue;
        if (child.type === "list") {
          this.list(child, from, { ...context, list: level + 1 });
          continue;
        }
        if (first && (child.type === "text" || child.type === "paragraph")) {
          first = false;
          this.paragraph(
            this.text(box) +
              (child.tokens
                ? this.inline(child.tokens, from)
                : this.text(decodeEntities(child.text))),
            {
              style: "ListParagraph",
              numId,
              level,
              ...(context.quote ? { left: indent } : {}),
            },
          );
          continue;
        }
        first = false;
        this.blocks([child], from, {
          ...context,
          listIndent: 720 * (level + 1),
        });
      }
    }
  }

  table(token: any, from: WritingDoc) {
    // A chapter that opens with a table still starts on its own page.
    if (this.pendingBookmark || this.pendingBreak)
      this.paragraph("", { style: "TableSpacer" });
    const columns = token.header.length;
    const width = Math.floor(this.contentWidth / columns);
    const cell = (c: any, i: number, header: boolean) => {
      const align = token.align[i];
      const jc =
        align === "center" || align === "right"
          ? `<w:jc w:val="${align}"/>`
          : "";
      const runs = this.inline(c.tokens, from, header ? { bold: true } : {});
      return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:pStyle w:val="TableText"/>${jc}</w:pPr>${runs}</w:p></w:tc>`;
    };
    const border = (side: string) =>
      `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBAB0"/>`;
    const rows = [
      `<w:tr><w:trPr><w:tblHeader/></w:trPr>${token.header.map((c: any, i: number) => cell(c, i, true)).join("")}</w:tr>`,
      ...token.rows.map(
        (row: any[]) =>
          `<w:tr>${row.map((c, i) => cell(c, i, false)).join("")}</w:tr>`,
      ),
    ];
    this.body.push(
      `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${rows.join("")}</w:tbl>`,
    );
    // Word needs a paragraph between a table and whatever follows.
    this.paragraph("", { style: "TableSpacer" });
  }
}

function roundedWords(words: number) {
  const step = words < 10000 ? 100 : 1000;
  return Math.max(step, Math.round(words / step) * step).toLocaleString("en");
}

function stylesXml(s: Style, smf: boolean, language: string) {
  const fonts = (font: string) =>
    `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`;
  const mono = smf ? "Courier New" : "Consolas";
  const heading = (level: number) => {
    const sizes = smf ? [24, 24, 24, 24, 24, 24] : [36, 30, 26, 23, 22, 22];
    const before = smf
      ? level === 1
        ? 2880
        : 240
      : [480, 360, 280, 240, 200, 200][level - 1];
    const props = smf
      ? `<w:keepNext/><w:spacing w:before="${before}" w:after="${level === 1 ? 480 : 0}" w:line="480" w:lineRule="auto"/><w:ind w:firstLine="0"/>${level === 1 ? '<w:jc w:val="center"/>' : ""}<w:outlineLvl w:val="${level - 1}"/>`
      : `<w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="120" w:line="264" w:lineRule="auto"/><w:outlineLvl w:val="${level - 1}"/>`;
    const run = smf
      ? `<w:b/><w:sz w:val="${sizes[level - 1]}"/>`
      : `<w:b/><w:color w:val="24221F"/><w:sz w:val="${sizes[level - 1]}"/>`;
    return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr>${props}</w:pPr><w:rPr>${run}</w:rPr></w:style>`;
  };
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NS}>
<w:docDefaults><w:rPrDefault><w:rPr>${fonts(s.font)}<w:sz w:val="${s.size}"/><w:szCs w:val="${s.size}"/><w:lang w:val="${escapeXml(language)}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="${s.after}" w:line="${s.line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:widowControl/>${s.indent ? `<w:ind w:firstLine="${s.indent}"/>` : ""}</w:pPr></w:style>
<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${smf ? 4320 : 2400}" w:after="240" w:line="${smf ? 480 : 276}" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr><w:rPr>${smf ? "" : '<w:sz w:val="48"/>'}</w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="480"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr><w:rPr>${smf ? "" : '<w:i/><w:sz w:val="26"/>'}</w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Contact"><w:name w:val="Contact"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr></w:style>
${[1, 2, 3, 4, 5, 6].map(heading).join("\n")}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="12" w:color="C9C4BB"/></w:pBdr><w:ind w:left="720" w:right="720"${smf ? "" : ' w:firstLine="0"'}/></w:pPr>${smf ? "" : '<w:rPr><w:color w:val="4A4640"/></w:rPr>'}</w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="${smf ? 0 : 60}"/><w:ind w:firstLine="0"/><w:contextualSpacing/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F1EC"/><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr><w:rPr>${fonts(mono)}<w:sz w:val="${s.size - 3}"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="SceneBreak"><w:name w:val="Scene Break"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${smf ? 0 : 240}" w:after="${smf ? 0 : 400}"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TableSpacer"><w:name w:val="Table Spacer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="12"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr></w:style>
<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr>${fonts(mono)}<w:sz w:val="${s.size - 2}"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${smf ? "000000" : "2F5D8A"}"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>
`;
}

function numberingXml() {
  const bullets = ["•", "◦", "▪"];
  const formats = ["decimal", "lowerLetter", "lowerRoman"];
  const level = (i: number, ordered: boolean) =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? formats[i % 3] : "bullet"}"/><w:lvlText w:val="${ordered ? `%${i + 1}.` : bullets[i % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const abstract = (id: number, ordered: boolean) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="multilevel"/>${Array.from({ length: 9 }, (_, i) => level(i, ordered)).join("")}</w:abstractNum>`;
  return (
    nums: string[],
  ) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${NS}>
${abstract(0, false)}
${abstract(1, true)}
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
${nums.join("\n")}
</w:numbering>
`;
}

const pageField = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

/** US and Canadian writers get Letter paper; everyone else A4. */
export function paperFor(language: string): "letter" | "a4" {
  return /-(US|CA|MX|PH)$/i.test(language) ? "letter" : "a4";
}

export async function buildDocx(
  m: Manuscript,
  docs: WritingDoc[],
  options: { now?: Date; paper?: "letter" | "a4" } = {},
): Promise<Uint8Array> {
  const now = options.now ?? new Date();
  const smf = m.options.manuscriptFormat;
  const style = smf ? MANUSCRIPT : MODERN;
  const paper = options.paper ?? paperFor(m.language);
  const [pageWidth, pageHeight] =
    paper === "letter" ? [12240, 15840] : [11906, 16838];
  const images = await loadImages(imageSources(m), !!m.options.remoteImages);
  const w = new Writer(m, docs, images, style, pageWidth - 2880);

  // Opening: a title page for a compiled manuscript, a title for one file.
  const titlePage = m.compiled;
  if (smf) {
    w.paragraph(w.text(m.author || " "), { style: "Contact" });
    w.paragraph(w.text(`About ${roundedWords(m.words)} words`), {
      style: "Contact",
    });
  }
  if (showsTitle(m)) w.paragraph(w.text(m.title), { style: "Title" });
  if (m.author)
    w.paragraph(w.text(smf ? `by ${m.author}` : m.author), {
      style: "Subtitle",
    });

  const chapters = m.compiled && m.options.chapters;
  m.chapters.forEach((chapter, i) => {
    w.startChapter(chapter.anchor, chapters || (i === 0 && titlePage));
    if (i > 0 && !chapters)
      w.paragraph(w.text(smf ? "#" : "*  *  *"), { style: "SceneBreak" });
    if (chapter.heading)
      w.paragraph(w.text(chapter.heading), { style: "Heading1" });
    w.blocks(chapter.tokens, chapter.doc, { quote: 0, list: 0, listIndent: 0 });
  });
  if (!w.body.length) w.paragraph("");

  const surname = m.author.split(/\s+/).at(-1) || "";
  const headerRuns = smf
    ? w.text(
        [surname, m.title.toUpperCase()].filter(Boolean).join(" / ") + " / ",
      ) + pageField
    : "";
  const headerId = smf ? w.rel("header", "header1.xml") : "";
  const footerId = smf ? "" : w.rel("footer", "footer1.xml");
  // No page number on a title page or on the first page of a manuscript.
  const differentFirst = titlePage || smf;
  const sectPr = `<w:sectPr>${headerId ? `<w:headerReference w:type="default" r:id="${headerId}"/>` : ""}${footerId ? `<w:footerReference w:type="default" r:id="${footerId}"/>` : ""}<w:pgSz w:w="${pageWidth}" w:h="${pageHeight}"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${differentFirst ? "<w:titlePg/>" : ""}</w:sectPr>`;

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS} ${DRAWING_NS}><w:body>${w.body.join("\n")}${sectPr}</w:body></w:document>
`;
  const stamp = now.toISOString().replace(/\.\d+Z$/, "Z");
  const images_ = [...new Set(w.media.map((f) => f.name.split(".").at(-1)))];
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${images_.map((ext) => `<Default Extension="${ext}" ContentType="image/${ext}"/>`).join("\n")}
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
${smf ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'}
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>
`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>
<Relationship Id="rId3" Type="${REL}/settings" Target="settings.xml"/>
${w.rels.join("\n")}
</Relationships>
`;
  return zip(
    [
      { name: "[Content_Types].xml", data: contentTypes },
      {
        name: "_rels/.rels",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>
</Relationships>
`,
      },
      { name: "word/document.xml", data: document },
      { name: "word/_rels/document.xml.rels", data: rels },
      {
        name: "word/styles.xml",
        data: stylesXml(style, smf, m.language),
      },
      { name: "word/numbering.xml", data: numberingXml()(w.nums) },
      {
        name: "word/settings.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${NS}><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>
`,
      },
      smf
        ? {
            name: "word/header1.xml",
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr ${NS}><w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr>${headerRuns}</w:p></w:hdr>
`,
          }
        : {
            name: "word/footer1.xml",
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr ${NS}><w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="center"/></w:pPr>${pageField}</w:p></w:ftr>
`,
          },
      {
        name: "docProps/core.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(m.title)}</dc:title>${m.author ? `<dc:creator>${escapeXml(m.author)}</dc:creator>` : ""}<dc:language>${escapeXml(m.language)}</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>
`,
      },
      {
        name: "docProps/app.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Faden</Application><Words>${m.words}</Words></Properties>
`,
      },
      ...w.media,
    ],
    now,
  );
}
