declare module "pdfkit/js/pdfkit.standalone.js" {
  import PDFDocument from "pdfkit";
  export default PDFDocument;
}
declare module "bidi-js" {
  type Levels = { levels: Uint8Array; paragraphs: { level: number }[] };
  export default function bidi(): {
    getEmbeddingLevels(text: string): Levels;
    getReorderedIndices(text: string, levels: Levels): number[];
  };
}
