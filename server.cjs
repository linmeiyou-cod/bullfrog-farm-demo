'use strict';

const { randomUUID } = require('node:crypto');
const { createReadStream, existsSync, mkdirSync, readFileSync, statSync } = require('node:fs');
const { createServer } = require('node:http');
const { dirname, join, relative, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { runInNewContext } = require('node:vm');

const webRoot = existsSync(join(__dirname, 'dist', 'index.html')) ? join(__dirname, 'dist') : __dirname;
const operations = require(join(webRoot, 'assets', 'operations.js'));
const records = require(join(webRoot, 'assets', 'farm-records.js'));
const { RecordError: RequestError, fail, maxPhotos, maxPhotoSize, verifyRevision, requireNewId, requireFarm } = records;
const databasePath = resolve(process.env.FARM_MANAGEMENT_DB || join(__dirname, 'data', 'farms.sqlite'));
const port = Number(process.env.FARM_MANAGEMENT_PORT || 8768);
const maxUploadSize = maxPhotos * maxPhotoSize + 128 * 1024;

const provinces = JSON.parse(readFileSync(join(webRoot, 'assets', 'regions.json'), 'utf8'));
const provinceIndex = new Map(provinces.map(province => [province.code, province]));

mkdirSync(dirname(databasePath), { recursive: true });
const db = new DatabaseSync(databasePath);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS farms (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY,
    farm_id TEXT NOT NULL REFERENCES farms(id),
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS farm_notes (
    farm_id TEXT NOT NULL REFERENCES farms(id),
    id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (farm_id, id)
  );
  CREATE TABLE IF NOT EXISTS data_version (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    version INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO data_version VALUES (1, 0);
`);

const getRow = db.prepare('SELECT * FROM farms WHERE id = ?');
const getRows = db.prepare('SELECT * FROM farms ORDER BY rowid');
const insertFarm = db.prepare('INSERT INTO farms (id, revision, payload) VALUES (?, 1, ?)');
const updateFarm = db.prepare('UPDATE farms SET payload = ?, revision = revision + 1 WHERE id = ?');
const updateArchive = db.prepare('UPDATE farms SET archived = ?, revision = revision + 1 WHERE id = ?');
const insertPhoto = db.prepare('INSERT INTO photos (id, farm_id, mime, bytes) VALUES (?, ?, ?, ?)');
const removePhoto = db.prepare('DELETE FROM photos WHERE farm_id = ? AND id = ?');
const readPhoto = db.prepare('SELECT mime, bytes FROM photos WHERE id = ?');
const getPerson = db.prepare('SELECT * FROM people WHERE id = ?');
const getPeople = db.prepare('SELECT * FROM people ORDER BY rowid');
const insertPerson = db.prepare('INSERT INTO people (id, revision, payload) VALUES (?, 1, ?)');
const updatePerson = db.prepare('UPDATE people SET payload = ?, revision = revision + 1 WHERE id = ?');
const getNote = db.prepare('SELECT revision FROM farm_notes WHERE farm_id = ? AND id = ?');
const getNotes = db.prepare('SELECT id, revision, payload FROM farm_notes WHERE farm_id = ? ORDER BY rowid DESC');
const insertNote = db.prepare('INSERT INTO farm_notes (farm_id, id, revision, payload) VALUES (?, ?, 1, ?)');
const updateNote = db.prepare('UPDATE farm_notes SET payload = ?, revision = revision + 1 WHERE farm_id = ? AND id = ?');
const getVersion = db.prepare('SELECT version FROM data_version WHERE singleton = 1');
const advanceVersion = db.prepare('UPDATE data_version SET version = version + 1 WHERE singleton = 1');

function transaction(action, write = true) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function sampleData(file, key) {
  const context = { window: {} };
  runInNewContext(readFileSync(join(webRoot, 'assets', file), 'utf8'), context);
  return context.window[key];
}

transaction(() => {
  if (getRows.get()) return;
  for (const farm of sampleData('farms.js', 'DEMO_FARMS')) {
    const { id, photos = [], ...details } = farm;
    const seed = {
      ...details,
      photos: photos.map((photo, index) => ({ ...photo, id: 'sample-' + (index + 1) })),
      operations: operations.exampleRecord(id),
      example: true,
    };
    insertFarm.run(id, JSON.stringify(seed));
  }
});

transaction(() => {
  if (getPeople.get()) return;
  for (const { id, ...person } of sampleData('people.js', 'DEMO_PEOPLE')) {
    insertPerson.run(id, JSON.stringify(person));
  }
});

function snapshot() {
  return {
    version: getVersion.get().version,
    farms: getRows.all().map(row => {
      const payload = JSON.parse(row.payload);
      return {
        ...payload,
        id: row.id,
        revision: row.revision,
        archived: Boolean(row.archived),
        region: records.locationNames(provinceIndex, payload),
      };
    }),
  };
}

function peopleSnapshot() {
  return {
    version: getVersion.get().version,
    people: getPeople.all().map(row => ({ ...JSON.parse(row.payload), id: row.id, revision: row.revision })),
  };
}

function notesSnapshot(farmId) {
  return {
    version: getVersion.get().version,
    notes: getNotes.all(farmId).map(row => ({ ...JSON.parse(row.payload), farmId, id: row.id, revision: row.revision })),
  };
}

function changeData(action, readSnapshot = snapshot) {
  return transaction(() => {
    action();
    advanceVersion.run();
    return readSnapshot();
  });
}

function savePersonRecord(id, input) {
  const row = getPerson.get(id);
  verifyRevision(row, input.revision, '人员资料');
  if (!row) requireNewId(id, '人员');
  const person = records.editedPerson(row && JSON.parse(row.payload), input, farmId => getRow.get(farmId));
  if (row) updatePerson.run(JSON.stringify(person), id);
  else insertPerson.run(id, JSON.stringify(person));
}

function saveNoteRecord(farmId, id, input) {
  records.requireNoteFarm(getRow.get(farmId));
  const row = getNote.get(farmId, id);
  verifyRevision(row, input.revision, '重要事项');
  if (!row) requireNewId(id, '事项');
  const payload = JSON.stringify(records.editedNote(input));
  if (row) updateNote.run(payload, farmId, id);
  else insertNote.run(farmId, id, payload);
}

function detectImage(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  fail(400, '请选择可以打开的 JPG、PNG 或 WebP 图片。');
}

async function readImages(files) {
  if (files.length > maxPhotos) fail(400, '每个场地最多保存 ' + maxPhotos + ' 张图片。');
  return Promise.all(files.map(async file => {
    if (!(file instanceof File) || file.size < 12 || file.size > maxPhotoSize) {
      fail(400, '每张图片大小需在 10 MB 以内。');
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const id = randomUUID();
    return { id, bytes, mime: detectImage(bytes), info: { id, src: 'api/photos/' + id } };
  }));
}

function saveFarm(id, input, uploads) {
  const row = getRow.get(id);
  if (row) requireFarm(row, input.revision);
  else {
    verifyRevision(row, input.revision);
    requireNewId(id, '场地');
  }
  const previous = row && JSON.parse(row.payload);
  const updated = records.editedFarm(previous, input, uploads.map(photo => photo.info), provinceIndex);
  const kept = new Set(updated.photos.map(photo => photo.id));
  if (row) updateFarm.run(JSON.stringify(updated), id);
  else insertFarm.run(id, JSON.stringify(updated));
  for (const photo of uploads) insertPhoto.run(photo.id, id, photo.mime, photo.bytes);
  for (const photo of previous?.photos ?? []) {
    if (!photo.example && !kept.has(photo.id)) removePhoto.run(id, photo.id);
  }
}

function send(response, status, mime, body, head = false) {
  response.writeHead(status, {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  response.end(head ? undefined : body);
}

function json(response, status, body) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(body));
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else {
        chunks.length = 0;
        reject(new RequestError(413, '上传内容太大，请缩小图片后重试。'));
      }
    });
    request.once('error', reject);
    request.once('end', () => resolve(Buffer.concat(chunks)));
  });
}

function readObject(text) {
  let data;
  try { data = JSON.parse(text); } catch { fail(400, '表单格式有误，请刷新后重试。'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, '表单格式有误，请刷新后重试。');
  return data;
}

async function api(request, response, pathname) {
  if (request.method === 'GET' && pathname === '/api/farms') return json(response, 200, transaction(snapshot, false));
  if (request.method === 'GET' && pathname === '/api/people') return json(response, 200, transaction(peopleSnapshot, false));
  if (request.method === 'GET' && pathname === '/api/regions') return json(response, 200, provinces);
  const photoMatch = /^\/api\/photos\/([a-z0-9-]+)$/.exec(pathname);
  if (request.method === 'GET' && photoMatch) {
    const photo = readPhoto.get(photoMatch[1]);
    if (!photo) fail(404, '找不到这张图片。');
    return send(response, 200, photo.mime, photo.bytes);
  }

  const farmMatch = /^\/api\/farms\/([A-Za-z0-9-]{1,48})(?:\/(operations|archive))?$/.exec(pathname);
  const personMatch = /^\/api\/people\/([A-Za-z0-9-]{1,48})$/.exec(pathname);
  const noteMatch = /^\/api\/farms\/([A-Za-z0-9-]{1,48})\/notes(?:\/([A-Za-z0-9-]{1,48}))?$/.exec(pathname);
  if (request.method === 'GET' && noteMatch && !noteMatch[2]) {
    const farmId = noteMatch[1];
    return json(response, 200, transaction(() => {
      records.requireNoteFarm(getRow.get(farmId));
      return notesSnapshot(farmId);
    }, false));
  }
  if (!farmMatch && !personMatch && !noteMatch) fail(404, '找不到请求的资料。');
  const origin = request.headers.origin;
  if (request.headers['x-farm-request'] !== '1' || (origin && origin !== 'http://' + request.headers.host)) {
    fail(403, '请从本机管理页面提交。');
  }
  if (personMatch) {
    if (request.method !== 'PUT') fail(405, '请重新打开人员编辑表单。');
    const input = readObject((await readBody(request, 48 * 1024)).toString('utf8'));
    return json(response, 200, changeData(() => savePersonRecord(personMatch[1], input), peopleSnapshot));
  }
  if (noteMatch) {
    const [, farmId, noteId] = noteMatch;
    if (request.method !== 'PUT' || !noteId) fail(405, '请重新打开事项编辑表单。');
    const input = readObject((await readBody(request, 24 * 1024)).toString('utf8'));
    return json(response, 200, changeData(() => saveNoteRecord(farmId, noteId, input), () => notesSnapshot(farmId)));
  }
  const [, id, action] = farmMatch;
  if (request.method === 'PUT' && !action) {
    const type = request.headers['content-type'];
    if (!type?.startsWith('multipart/form-data;')) fail(400, '请从场地表单提交资料。');
    const bytes = await readBody(request, maxUploadSize);
    let form;
    try { form = await new Response(bytes, { headers: { 'content-type': type } }).formData(); }
    catch { fail(400, '上传未完成，请重新选择图片。'); }
    const input = readObject(form.get('farm'));
    const uploads = await readImages(form.getAll('image'));
    return json(response, 200, changeData(() => saveFarm(id, input, uploads)));
  }
  if (request.method !== 'POST' || !action) fail(405, '请重新打开场地管理页面。');
  const input = readObject((await readBody(request, 4096)).toString('utf8'));
  return json(response, 200, changeData(() => {
    const row = getRow.get(id);
    requireFarm(row, input.revision, action !== 'archive');
    if (action === 'archive') {
      if (typeof input.archived !== 'boolean') fail(400, '请选择删除或恢复。');
      updateArchive.run(Number(input.archived), id);
    } else {
      const payload = JSON.parse(row.payload);
      records.validated(() => operations.applyOperation(payload.operations, input));
      updateFarm.run(JSON.stringify(payload), id);
    }
  }));
}

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};

function staticFile(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') fail(405, '请从网页打开预览。');
  const route = pathname === '/' ? '/index.html' : pathname;
  if (!['/index.html', '/farm.html', '/manage.html'].includes(route) && !/^\/assets\/[\w./-]+$/.test(route)) {
    fail(404, '找不到这个页面。');
  }
  const file = resolve(webRoot, '.' + route);
  if (relative(webRoot, file).startsWith('..') || !existsSync(file) || !statSync(file).isFile()) {
    fail(404, '找不到这项资源。');
  }
  const extension = file.slice(file.lastIndexOf('.'));
  const mime = types[extension] || 'application/octet-stream';
  if (extension === '.html') {
    const body = readFileSync(file, 'utf8').replace(/data-farm-mode="(?:sample|browser)"/, 'data-farm-mode="managed"');
    send(response, 200, mime, body, request.method === 'HEAD');
  } else {
    response.writeHead(200, { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  }
}

const server = createServer(async (request, response) => {
  try {
    const host = request.headers.host;
    const address = server.address();
    if (host !== '127.0.0.1:' + address.port && host !== 'localhost:' + address.port) {
      fail(403, '请使用本机预览地址。');
    }
    const pathname = new URL(request.url, 'http://' + host).pathname;
    if (pathname.startsWith('/api/')) await api(request, response, pathname);
    else staticFile(request, response, pathname);
  } catch (error) {
    if (!(error instanceof RequestError)) console.error(error);
    if (!response.headersSent) json(response, error.status || 500, {
      error: error.status ? error.message : '保存服务暂时不可用，请稍后重试。',
    });
    else response.end();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log('Farm management preview: http://127.0.0.1:' + server.address().port + '/');
});
