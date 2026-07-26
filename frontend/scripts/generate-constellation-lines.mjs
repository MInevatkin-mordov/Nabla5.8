// Разово подтягивает координаты звёзд (по номерам HIP из каталога Hipparcos)
// и собирает src/data/constellationLines.json со всеми 88 официальными
// астеризмами (данные линий — из Stellarium, skycultures/modern_st).
//
// Запуск (нужен интернет, Node 18+ с глобальным fetch):
//   node scripts/generate-constellation-lines.mjs
//
// Источник координат звёзд: HYG Database v3 (David Nash, CC BY-SA 4.0)
// https://github.com/astronexus/HYG-Database — CSV с колонками hip,ra,dec,mag,...
// (ra в базе — часы, конвертируем в градусы; dec — уже в градусах).

import { writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const HYG_URL =
  "https://raw.githubusercontent.com/astronexus/HYG-Database/master/hygdata_v3.csv";

async function main() {
  const linesPath = path.join(__dirname, "stellarium_modern_st_lines.json");
  const constellations = JSON.parse(await readFile(linesPath, "utf-8"));

  const neededHip = new Set();
  for (const c of constellations) {
    for (const [a, b] of c.hipLines) {
      neededHip.add(a);
      neededHip.add(b);
    }
  }
  console.log(`Нужно позиций для ${neededHip.size} звёзд (HIP). Скачиваю HYG базу...`);

  const res = await fetch(HYG_URL);
  if (!res.ok) {
    throw new Error(`Не удалось скачать HYG базу: ${res.status} ${res.statusText}`);
  }
  const csvText = await res.text();

  const lines = csvText.split("\n");
  const header = lines[0].split(",");
  const idxHip = header.indexOf("hip");
  const idxRa = header.indexOf("ra"); // в часах (0-24)
  const idxDec = header.indexOf("dec"); // в градусах
  if (idxHip === -1 || idxRa === -1 || idxDec === -1) {
    throw new Error("Неожиданный формат CSV — проверь колонки hip/ra/dec вручную.");
  }

  const hipPos = new Map(); // hip -> {ra_deg, dec_deg}
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    if (!row) continue;
    const cols = row.split(",");
    const hip = parseInt(cols[idxHip], 10);
    if (!hip || !neededHip.has(hip)) continue;
    const raHours = parseFloat(cols[idxRa]);
    const decDeg = parseFloat(cols[idxDec]);
    if (Number.isNaN(raHours) || Number.isNaN(decDeg)) continue;
    hipPos.set(hip, { ra: raHours * 15, dec: decDeg });
  }

  console.log(`Найдены позиции для ${hipPos.size} из ${neededHip.size} звёзд.`);
  const missing = [...neededHip].filter((h) => !hipPos.has(h));
  if (missing.length) {
    console.warn(
      `Не найдены (пропущу отрезки с ними): ${missing.slice(0, 20).join(", ")}` +
        (missing.length > 20 ? ` и ещё ${missing.length - 20}` : "")
    );
  }

  const output = constellations.map((c) => {
    const segments = [];
    for (const [a, b] of c.hipLines) {
      const pa = hipPos.get(a);
      const pb = hipPos.get(b);
      if (!pa || !pb) continue;
      segments.push([
        [pa.ra, pa.dec],
        [pb.ra, pb.dec],
      ]);
    }
    return { id: c.id, name: c.name, lines: segments };
  });

  const outPath = path.join(__dirname, "..", "src", "data", "constellationLines.json");
  await writeFile(outPath, JSON.stringify(output, null, 2), "utf-8");
  console.log(`Готово: ${outPath}`);
  console.log(
    `Всего созвездий: ${output.length}, всего отрезков: ${output.reduce(
      (n, c) => n + c.lines.length,
      0
    )}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
