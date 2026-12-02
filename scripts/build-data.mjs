// raw/ 폴더의 공공데이터(CSV, XLSX)를 public/data/stops.json 으로 변환
// 사용: node scripts/build-data.mjs [--region 서울특별시]
//   --region: 전국 파일(도시명 컬럼이 있는 파일)에서 해당 지역 행만 사용 (여러 개는 쉼표로)
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import iconv from 'iconv-lite';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const RAW = path.join(ROOT, 'raw');
const OUT = path.join(ROOT, 'public', 'data', 'stops.json');

const args = process.argv.slice(2);
const regionArg = args.includes('--region') ? args[args.indexOf('--region') + 1] : null;
const regions = regionArg ? regionArg.split(',').map((s) => s.trim()).filter(Boolean) : null;

const norm = (s) => String(s ?? '').replace(/\s/g, '').toLowerCase();

// 컬럼 후보 (정확히 일치하는 이름)
const COLS = {
  name: ['정류장명', '정류소명', '역사명', '역명'],
  lat: ['위도', '역위도', 'y좌표', 'lat'],
  lng: ['경도', '역경도', 'x좌표', 'lng', 'lon'],
  line: ['노선명', '호선'],
  city: ['도시명'],
  id: ['정류장번호', '정류소번호', 'ars', 'ars_id', 'arsid', '역번호'],
  type: ['정류소타입', '정류소유형'],
};

function findCol(header, key) {
  const h = header.map(norm);
  for (const c of COLS[key]) {
    const i = h.indexOf(c);
    if (i >= 0) return i;
  }
  return -1;
}

function readCsv(file) {
  const buf = fs.readFileSync(file);
  let text = buf.toString('utf8');
  if (text.includes('�')) text = iconv.decode(buf, 'euc-kr');
  const wb = XLSX.read(text, { type: 'string', raw: true });
  return [XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null })];
}

function readXlsx(file) {
  const wb = XLSX.readFile(file);
  return wb.SheetNames.map((s) => XLSX.utils.sheet_to_json(wb.Sheets[s], { header: 1, raw: true, defval: null }));
}

const inKorea = (lat, lng) => lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132;
const round6 = (v) => Math.round(v * 1e6) / 1e6;

const stops = [];
const seen = new Set();
const report = [];

const files = fs.readdirSync(RAW).sort();
// 지역 전용 파일(예: 서울시 버스정류소)이 있으면 전국 파일의 같은 지역 행은 빼고 전용 파일을 씀
// (전국 파일에도 서울 정류장이 있어서 좌표가 조금 다른 중복이 생기기 때문)
const dedicatedCities = files.filter((f) => f.includes('서울') && !f.includes('컬럼정의')).length ? ['서울특별시'] : [];

for (const f of files) {
  const file = path.join(RAW, f);
  const ext = path.extname(f).toLowerCase();
  if (!['.csv', '.xlsx', '.xls'].includes(ext)) continue;

  const sheets = ext === '.csv' ? readCsv(file) : readXlsx(file);
  for (const rows of sheets) {
    // 헤더: 첫 5줄 안에서 위도, 경도 컬럼이 같이 있는 줄
    let hi = -1;
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      if (findCol(rows[i] || [], 'lat') >= 0 && findCol(rows[i] || [], 'lng') >= 0) { hi = i; break; }
    }
    if (hi < 0) { report.push(`건너뜀 (위도/경도 컬럼 없음): ${f}`); continue; }

    const header = rows[hi];
    const c = Object.fromEntries(Object.keys(COLS).map((k) => [k, findCol(header, k)]));
    if (c.name < 0) { report.push(`건너뜀 (이름 컬럼 없음): ${f}`); continue; }

    const kind = norm(header[c.name]).includes('역') ? 's' : 'b';
    const fallbackCity = f.includes('서울') ? '서울특별시' : '';

    // 좌표 값 확인 (서울 파일 좌표계 점검용)
    const sample = rows[hi + 1] || [];
    console.log(`[${f}] 종류=${kind} 이름=${header[c.name]} 위도=${header[c.lat]}(${sample[c.lat]}) 경도=${header[c.lng]}(${sample[c.lng]})`);

    let kept = 0, dropRange = 0, dropRegion = 0, dropType = 0, dup = 0, dropDedicated = 0;
    for (let r = hi + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row) continue;
      let name = String(row[c.name] ?? '').trim();
      if (!name) continue;
      // 지하철역 이름 통일: 노선마다 강남구청 / 강남구청역 처럼 다르게 적혀 있음 → 역을 뺀 이름으로 저장 (화면에서 역을 붙임)
      if (kind === 's' && name.length > 2 && name.endsWith('역')) name = name.slice(0, -1);

      if (c.type >= 0 && String(row[c.type] ?? '').includes('선착장')) { dropType++; continue; }
      if (c.city >= 0) {
        const city = String(row[c.city] ?? '');
        if (regions && !regions.some((g) => city.startsWith(g))) { dropRegion++; continue; }
        if (dedicatedCities.some((g) => city.startsWith(g))) { dropDedicated++; continue; }
      }

      let lat = parseFloat(row[c.lat]);
      let lng = parseFloat(row[c.lng]);
      if (!inKorea(lat, lng)) {
        if (inKorea(lng, lat)) [lat, lng] = [lng, lat];
        else { dropRange++; continue; }
      }
      lat = round6(lat);
      lng = round6(lng);

      const key = `${name}|${lat}|${lng}`;
      if (seen.has(key)) { dup++; continue; }
      seen.add(key);

      const extra = String((c.line >= 0 && row[c.line]) || (c.city >= 0 && row[c.city]) || fallbackCity).trim();
      const id = c.id >= 0 && row[c.id] != null ? String(row[c.id]).trim() : '';
      stops.push([name, lat, lng, kind, extra, id]);
      kept++;
    }
    report.push(`${f}: ${kept}개 사용 (범위 밖 ${dropRange}, 지역 제외 ${dropRegion}, 전용 파일로 대체 ${dropDedicated}, 선착장 ${dropType}, 중복 ${dup})`);
  }
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(stops));

console.log('\n' + report.join('\n'));
const bus = stops.filter((s) => s[3] === 'b').length;
console.log(`\n버스 ${bus}개, 지하철 ${stops.length - bus}개, 합계 ${stops.length}개${regions ? ` (지역: ${regions.join(', ')})` : ''}`);
console.log(`출력: ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024 / 1024).toFixed(2)} MB)`);
console.log('샘플:');
for (let i = 0; i < 5; i++) console.log(JSON.stringify(stops[Math.floor((i * stops.length) / 5)]));
