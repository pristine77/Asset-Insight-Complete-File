import archiver from "archiver";
import PizZip from "pizzip";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const DOCUMENT = "word/document.xml";
const RELATIONSHIPS = "word/_rels/document.xml.rels";
const IMAGE_RELATIONSHIP = /<Relationship Id="(rId\d+)" Type="(http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/image)" Target="(media\/[a-f\d]+\.jpg)"\/>/g;

/** Assemble internally generated CR packages with a shared document layout. */
export async function assembleConditionReportDocx(parts: AsyncIterable<Buffer>): Promise<Buffer> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "assetinsight-cr-docx-"));
  const bodyPath = path.join(directory, "document.xml");
  const archivePath = path.join(directory, "condition-report.docx");
  const archive = archiver("zip");
  const finished = pipeline(archive, createWriteStream(archivePath, { flags: "wx" }));
  // The sink can fail while the next document part is still being rendered.
  void finished.catch(() => {});
  archive.on("warning", (error) => archive.destroy(error));

  async function appendBytes(name: string, data: Buffer | string, store = false) {
    const written = once(archive, "entry");
    archive.append(data, { name, store });
    await Promise.race([written, finished]);
  }

  let documentSuffix: string | undefined;
  let fixedRelationships: string | undefined;
  const mediaRelationships: string[] = [];
  const relationshipByMedia = new Map<string, string>();
  let drawingId = 0;
  try {
    for await (const part of parts) {
      const zip = new PizZip(part);
      const xml = zip.file(DOCUMENT)?.asText();
      const relationships = zip.file(RELATIONSHIPS)?.asText();
      const start = xml ? xml.indexOf("<w:body>") : -1;
      const end = xml ? xml.lastIndexOf("<w:sectPr>") : -1;
      if (!xml || !relationships || start < 0 || end <= start) {
        throw new Error("Condition report document part is missing its standard layout.");
      }
      if (documentSuffix === undefined) {
        documentSuffix = xml.slice(end);
        fixedRelationships = relationships.replace(IMAGE_RELATIONSHIP, "");
        await fs.writeFile(bodyPath, xml.slice(0, start + "<w:body>".length), { flag: "wx" });
        for (const [name, entry] of Object.entries(zip.files)) {
          if (entry.dir || name === DOCUMENT || name === RELATIONSHIPS || name.startsWith("word/media/")) continue;
          await appendBytes(name, entry.asNodeBuffer());
        }
      }

      const partRelationships = new Map<string, string>();
      for (const [, partId, kind, target] of relationships.matchAll(IMAGE_RELATIONSHIP)) {
        let composedId = relationshipByMedia.get(target);
        if (!composedId) {
          composedId = `rId${1_000 + relationshipByMedia.size}`;
          const media = zip.file(`word/${target}`)?.asNodeBuffer();
          if (!media) throw new Error("Condition report document part is missing an embedded photo.");
          await appendBytes(`word/${target}`, media, true);
          mediaRelationships.push(`<Relationship Id="${composedId}" Type="${kind}" Target="${target}"/>`);
          relationshipByMedia.set(target, composedId);
        }
        partRelationships.set(partId, composedId);
      }

      const body = xml.slice(start + "<w:body>".length, end)
        .replace(/r:embed="(rId\d+)"/g, (_match, partId: string) => {
          const composedId = partRelationships.get(partId);
          if (!composedId) throw new Error("Condition report photo is missing its document relationship.");
          return `r:embed="${composedId}"`;
        })
        .replace(/<wp:docPr id="\d+"/g, () => `<wp:docPr id="${++drawingId}"`);
      await fs.appendFile(bodyPath, body);
    }

    if (documentSuffix === undefined || !fixedRelationships?.endsWith("</Relationships>")) {
      throw new Error("Condition report document parts could not be assembled.");
    }
    await fs.appendFile(bodyPath, documentSuffix);
    await appendBytes(RELATIONSHIPS, fixedRelationships.replace("</Relationships>", `${mediaRelationships.join("")}</Relationships>`));
    archive.file(bodyPath, { name: DOCUMENT });
    await Promise.all([archive.finalize(), finished]);
    return await fs.readFile(archivePath);
  } finally {
    archive.destroy();
    await finished.catch(() => {});
    await fs.rm(directory, { force: true, recursive: true });
  }
}
