import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { buildHydraContextBlock, usesServerPrompt } from "./context-format.mjs";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const OUTPUT_NAME = /^hydradb-recall-[0-9a-f-]{36}\.txt$/;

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
  const file = path.join(folder, `hydradb-recall-${randomUUID()}.txt`);
  if (/[\x00-\x1f<>]/.test(file) || !canReference(file)) return "";
  try {
    if (await fs.realpath(cwd) !== cwd || !await ownedDirectory(cwd) ||
      !await ownedDirectory(root, { create: true }) ||
      !await ownedDirectory(folder, { create: true, privateOnly: true })) return "";
    const ignore = path.join(folder, ".gitignore");
    await fs.writeFile(ignore, "*\n", { flag: "wx", mode: 0o600 }).catch(async (error) => {
      if (error.code !== "EEXIST") throw error;
      if (!(await fs.lstat(ignore)).isFile() || (await fs.readFile(ignore, "utf8")) !== "*\n") throw error;
    });
    await fs.writeFile(file, whole, { flag: "wx", mode: 0o600 });
  } catch {
    return "";
  }
  await expireOutputs(folder);
  return file;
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
