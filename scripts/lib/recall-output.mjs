import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { buildHydraContextBlock, usesServerPrompt } from "./context-format.mjs";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const OUTPUT_NAME = /^hydradb-recall-[0-9a-f-]{36}(?:-read)?\.txt$/;
const MAX_READ_LINE_BYTES = 4000;

function readView(whole) {
  const lines = whole.split("\n");
  if (lines.every((line) => Buffer.byteLength(line) <= MAX_READ_LINE_BYTES)) return null;
  const wrapped = lines.flatMap((line) => {
    if (Buffer.byteLength(line) <= MAX_READ_LINE_BYTES) return [line];
    const segments = [];
    let start = 0;
    let offset = 0;
    let bytes = 0;
    for (const character of line) {
      const width = Buffer.byteLength(character);
      if (bytes + width > MAX_READ_LINE_BYTES - 4) {
        segments.push(line.slice(start, offset));
        start = offset;
        bytes = 0;
      }
      offset += character.length;
      bytes += width;
    }
    segments.push(line.slice(start));
    return segments.map((segment, index) => index ? `↳ ${segment}` : segment);
  });
  return ["[Muse Read view: lines starting with ↳ continue the previous line.]", ...wrapped].join("\n");
}

async function ownedDirectory(folder, { create = false, privateOnly = false } = {}) {
  if (create) {
    await fs.mkdir(folder, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  const info = await fs.lstat(folder);
  return info.isDirectory() && (!process.getuid ||
    (info.uid === process.getuid() && !(info.mode & (privateOnly ? 0o077 : 0o022))));
}

async function expireOutputs(folder) {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !OUTPUT_NAME.test(entry.name)) continue;
    const file = path.join(folder, entry.name);
    const info = await fs.lstat(file).catch(() => null);
    if (info?.isFile() && Date.now() - info.mtimeMs > MAX_AGE_MS) await fs.unlink(file).catch(() => {});
  }
}

export async function saveRecallOutput(cwd, whole, canReference = () => true) {
  const root = path.join(cwd, ".hydradb-plugin-data");
  const folder = path.join(root, "recall");
  const stem = path.join(folder, `hydradb-recall-${randomUUID()}`);
  const file = `${stem}.txt`;
  const view = readView(whole);
  const readPath = view ? `${stem}-read.txt` : file;
  if (/[\x00-\x1f<>]/.test(file) || !canReference(readPath)) return null;
  try {
    if (await fs.realpath(cwd) !== cwd || !await ownedDirectory(cwd) ||
      !await ownedDirectory(root, { create: true }) ||
      !await ownedDirectory(folder, { create: true, privateOnly: true })) return null;
    const ignore = path.join(folder, ".gitignore");
    await fs.writeFile(ignore, "*\n", { flag: "wx", mode: 0o600 }).catch(async (error) => {
      if (error.code !== "EEXIST") throw error;
      if (!(await fs.lstat(ignore)).isFile() || (await fs.readFile(ignore, "utf8")) !== "*\n") throw error;
    });
    await fs.writeFile(file, whole, { flag: "wx", mode: 0o600 });
    if (view) await fs.writeFile(readPath, view, { flag: "wx", mode: 0o600 });
  } catch {
    return null;
  }
  await expireOutputs(folder);
  return { file, readPath };
}

export async function recallBlock(recall, cwd) {
  const inline = buildHydraContextBlock(recall);
  if (!usesServerPrompt(recall.memory) && !usesServerPrompt(recall.knowledge)) return inline;
  if (recall.maxContextChars == null && recall.maxOutputBytes == null) return inline;
  const whole = buildHydraContextBlock({ ...recall, maxContextChars: null, maxOutputBytes: null });
  if (whole === inline) return inline;

  let preview;
  const file = await saveRecallOutput(cwd, whole, (restPath) => {
    preview = buildHydraContextBlock({ ...recall, restPath });
    return preview.includes(JSON.stringify(restPath));
  });
  return file ? preview : inline;
}
