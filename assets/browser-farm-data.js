(() => {
  'use strict';

  const operations = window.FrogOperations;
  const records = window.FarmRecords;
  const databaseName = 'bullfrog-farm-demo:' + new URL('./', location.href).pathname;
  const links = new Map();
  let linkVersion = -1;
  let catalog;
  let connection;

  function regions() {
    if (!catalog) {
      catalog = fetch('assets/regions.json').then(response => {
        if (!response.ok) records.fail(503, '地区列表暂时无法加载，请刷新演示页面。');
        return response.json();
      }).catch(error => { catalog = undefined; throw error; });
    }
    return catalog;
  }

  function seed() {
    return {
      version: 0,
      farms: window.DEMO_FARMS.map(({ photos = [], ...farm }) => ({
        ...farm, revision: 1, archived: false, example: true,
        photos: photos.map((photo, index) => ({ ...photo, id: 'sample-' + (index + 1) })),
        operations: operations.readLocalFarm(farm.id),
      })),
      people: window.DEMO_PEOPLE.map(person => ({ ...person, revision: 1 })),
    };
  }

  function database() {
    if (connection) return connection;
    connection = new Promise((resolve, reject) => {
      const open = indexedDB.open(databaseName, 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore('state').put(seed(), 'main');
        db.createObjectStore('photos', { keyPath: 'id' });
      };
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        resolve(db);
      };
      open.onerror = () => reject(new records.RecordError(503, '浏览器无法读取演示资料。'));
    }).catch(error => { connection = undefined; throw error; });
    return connection;
  }

  async function transact(change, includePhotos = false) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['state', 'photos'], change ? 'readwrite' : 'readonly');
      const stateStore = tx.objectStore('state');
      const photoStore = tx.objectStore('photos');
      let state, images = [], error;
      tx.oncomplete = () => resolve({ state, images });
      tx.onabort = () => {
        const message = tx.error?.name === 'QuotaExceededError'
          ? '此浏览器的存储空间不足，请减少照片后再试。' : '浏览器暂时无法保存演示资料。';
        reject(error || new records.RecordError(507, message));
      };
      const get = stateStore.get('main');
      get.onsuccess = () => {
        state = get.result;
        try {
          if (change) {
            change(state, photoStore);
            state.version += 1;
            stateStore.put(state, 'main');
          }
          if (includePhotos) {
            const photos = photoStore.getAll();
            photos.onsuccess = () => { images = photos.result; };
          }
        } catch (failure) {
          error = failure;
          tx.abort();
        }
      };
    });
  }

  function cachePhotoLinks(state, images) {
    if (state.version < linkVersion) return;
    linkVersion = state.version;
    const used = new Set(images.map(image => image.id));
    for (const [id, url] of links) {
      if (!used.has(id)) {
        URL.revokeObjectURL(url);
        links.delete(id);
      }
    }
    for (const { id, blob } of images) {
      if (!links.has(id)) links.set(id, URL.createObjectURL(blob));
    }
  }

  async function farmSnapshot(change) {
    const index = new Map((await regions()).map(province => [province.code, province]));
    const { state, images } = await transact(change && ((data, photos) => change(data, photos, index)), true);
    cachePhotoLinks(state, images);
    return {
      version: state.version,
      farms: state.farms.map(farm => ({
        ...farm, region: records.locationNames(index, farm),
        photos: farm.photos.map(photo => photo.localPhoto ? { ...photo, src: links.get(photo.id) } : photo),
      })),
    };
  }

  async function peopleSnapshot(change) {
    const { state } = await transact(change);
    return { version: state.version, people: state.people };
  }

  async function notesSnapshot(farmId, noteId, input) {
    const change = noteId && (state => {
      records.requireNoteFarm(state.farms.find(farm => farm.id === farmId));
      const notes = state.notes ??= [];
      const previous = notes.find(note => note.farmId === farmId && note.id === noteId);
      records.verifyRevision(previous, input.revision, '重要事项');
      if (!previous) records.requireNewId(noteId, '事项');
      const next = records.editedNote(input);
      if (previous) Object.assign(previous, next, { revision: previous.revision + 1 });
      else notes.push({ ...next, id: noteId, farmId, revision: 1 });
    });
    const { state } = await transact(change);
    if (!change) records.requireNoteFarm(state.farms.find(farm => farm.id === farmId));
    const notes = (state.notes ?? []).filter(note => note.farmId === farmId).reverse();
    return { version: state.version, notes };
  }

  function uploadedPhotos(data) {
    const files = data.getAll('image');
    if (files.length > records.maxPhotos) records.fail(400, '请核对本次上传的图片。');
    return files.map(file => {
      if (!(file instanceof Blob) || file.size < 12 || file.size > records.maxPhotoSize
          || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        records.fail(400, '请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。');
      }
      return { id: crypto.randomUUID(), blob: file.slice(0, file.size, file.type) };
    });
  }

  function saveFarm(id, data) {
    let input;
    try { input = JSON.parse(data.get('farm')); }
    catch { records.fail(400, '表单格式有误，请重新打开场地。'); }
    if (!input || typeof input !== 'object') records.fail(400, '请核对场地表单。');
    const uploaded = uploadedPhotos(data);
    return farmSnapshot((state, photos, provinces) => {
      const previous = state.farms.find(farm => farm.id === id);
      if (previous) records.requireFarm(previous, input.revision);
      else {
        records.verifyRevision(previous, input.revision);
        records.requireNewId(id, '场地');
      }
      const oldPhotos = previous?.photos ?? [];
      const newPhotos = uploaded.map(({ id: photoId }) => ({ id: photoId, localPhoto: true }));
      const next = records.editedFarm(previous, input, newPhotos, provinces);
      if (previous) Object.assign(previous, next, { revision: previous.revision + 1 });
      else state.farms.push({ ...next, id, revision: 1, archived: false });
      const activePhotos = new Set(next.photos.map(photo => photo.id));
      for (const photo of uploaded) photos.put(photo);
      for (const photo of oldPhotos) {
        if (photo.localPhoto && !activePhotos.has(photo.id)) photos.delete(photo.id);
      }
    });
  }

  function changeFarm(id, action, input) {
    return farmSnapshot(state => {
      const farm = state.farms.find(item => item.id === id);
      records.requireFarm(farm, input.revision, action !== 'archive');
      if (action === 'archive') {
        if (typeof input.archived !== 'boolean') records.fail(400, '请选择删除或恢复。');
        farm.archived = input.archived;
      } else {
        records.validated(() => operations.applyOperation(farm.operations, input));
      }
      farm.revision += 1;
    });
  }

  function savePerson(id, input) {
    return peopleSnapshot(state => {
      const previous = state.people.find(person => person.id === id);
      records.verifyRevision(previous, input.revision, '人员资料');
      if (!previous) records.requireNewId(id, '人员');
      const next = records.editedPerson(previous, input, farmId => state.farms.find(farm => farm.id === farmId));
      if (previous) Object.assign(previous, next, { revision: previous.revision + 1 });
      else state.people.push({ ...next, id, revision: 1 });
    });
  }

  window.BrowserFarmData = {
    request(path, method, data) {
      if (path === 'regions') return regions();
      if (path === 'farms') return farmSnapshot();
      if (path === 'people') return peopleSnapshot();
      const [group, id, action, noteId] = path.split('/');
      if (group === 'people' && method === 'PUT') return savePerson(id, data);
      if (group === 'farms' && action === 'notes') {
        if (method === 'GET' && !noteId) return notesSnapshot(id);
        if (method === 'PUT' && noteId) return notesSnapshot(id, noteId, data);
        records.fail(405, '请重新打开事项编辑表单。');
      }
      if (group === 'farms' && method === 'PUT') return saveFarm(id, data);
      if (group === 'farms' && method === 'POST') return changeFarm(id, action, data);
      records.fail(404, '找不到这项演示资料。');
    },
  };
})();
