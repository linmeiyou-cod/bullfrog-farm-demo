(() => {
  'use strict';

  const mode = document.documentElement.dataset.farmMode;
  const browserDemo = mode === 'browser' && location.protocol !== 'file:';
  const enabled = mode === 'managed' || browserDemo;
  const change = 'farm-records-changed';
  const channel = enabled && typeof BroadcastChannel === 'function'
    ? new BroadcastChannel(change + ':' + new URL('./', location.href).pathname) : null;
  let version = -1;
  let records = [];

  function accept(data) {
    if (data.version <= version) return;
    version = data.version;
    records = data.farms;
    window.dispatchEvent(new Event(change));
  }

  async function request(path, method = 'GET', data) {
    if (browserDemo) return window.BrowserFarmData.request(path, method, data);
    const multipart = data instanceof FormData;
    const headers = method === 'GET' ? {} : { 'X-Farm-Request': '1' };
    if (data && !multipart) headers['Content-Type'] = 'application/json';
    const body = multipart ? data : JSON.stringify(data);
    const response = await fetch('api/' + path, { method, headers, body, cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || '本机服务未能完成这次操作。');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  async function refresh() {
    accept(await request('farms'));
  }

  async function write(path, method, data) {
    try {
      const result = await request(path, method, data);
      accept(result);
      channel?.postMessage(version);
    } catch (error) {
      if (error.status === 409) refresh().catch(() => {});
      if (!error.status) throw new Error('连接已中断，请刷新页面核对保存结果。');
      throw error;
    }
  }

  const ready = enabled ? refresh().then(() => true, () => {
    for (const message of document.querySelectorAll('[data-store-error]')) {
      if (browserDemo) message.textContent = '暂时无法读取演示资料，请刷新页面。';
      message.hidden = false;
    }
    return false;
  }) : Promise.resolve(true);
  const refreshQuietly = () => refresh().catch(() => {});

  if (enabled) {
    for (const link of document.querySelectorAll('[data-managed-only]')) link.hidden = false;
    for (const label of document.querySelectorAll('[data-managed-label]')) {
      label.textContent = browserDemo ? '在线演示' : '本机管理预览';
    }
    if (browserDemo) {
      for (const note of document.querySelectorAll('[data-browser-demo]')) note.hidden = false;
    }
    if (channel) channel.onmessage = event => { if (event.data > version) refreshQuietly(); };
    window.addEventListener('pageshow', event => { if (event.persisted) refreshQuietly(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshQuietly();
    });
  }

  function list() {
    return enabled ? records : window.DEMO_FARMS;
  }

  const notesPath = farmId => 'farms/' + encodeURIComponent(farmId) + '/notes';

  window.FarmStore = {
    enabled, ready, list,
    active: () => list().filter(farm => !farm.archived),
    find: id => list().find(farm => farm.id === id),
    subscribe: callback => window.addEventListener(change, callback),
    regions: () => request('regions'),
    people: () => request('people'),
    savePerson: (id, data) => request('people/' + encodeURIComponent(id), 'PUT', data),
    notes: farmId => request(notesPath(farmId)),
    saveNote: (farmId, id, data) => request(notesPath(farmId) + '/' + encodeURIComponent(id), 'PUT', data),
    save: (id, data) => write('farms/' + encodeURIComponent(id), 'PUT', data),
    recordOperation: (id, data) => write('farms/' + encodeURIComponent(id) + '/operations', 'POST', data),
    setArchived: (farm, archived) => write('farms/' + encodeURIComponent(farm.id) + '/archive', 'POST', {
      archived, revision: farm.revision,
    }),
  };
})();
