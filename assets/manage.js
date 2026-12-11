(async () => {
  'use strict';

  const store = window.FarmStore;
  const operations = window.FrogOperations;
  const get = id => document.getElementById(id);
  const ledger = get('ledger-list');
  const activeTab = get('tab-active');
  const deletedTab = get('tab-deleted');
  const search = get('find-farm');
  const form = get('farm-form');
  const editor = get('farm-editor');
  const archive = get('archive-dialog');
  const photoFiles = get('photo-files');
  const photoList = get('photo-selection');
  const monthInput = get('edit-month');
  const saveButton = get('save-farm');
  const fields = {
    name: get('edit-name'), address: get('edit-address'), province: get('edit-province'),
    city: get('edit-city'), district: get('edit-district'), grade: get('edit-grade'),
    area: get('edit-area'), feedStock: get('edit-feed-stock'), frogStock: get('edit-frog-stock'),
    feedSold: get('edit-feed-sold'), frogSold: get('edit-frog-sold'),
  };
  let deleted = false;
  let draft;
  let archiveFarm;
  let saving = false;
  let validatingPhotos = false;

  if (!store.enabled) {
    get('manage-unavailable').hidden = false;
    return;
  }
  if (!await store.ready) return;

  let provinces;
  try { provinces = await store.regions(); }
  catch {
    const message = document.querySelector('[data-store-error]');
    message.textContent = '地区列表暂时无法加载，请刷新本机预览。';
    message.hidden = false;
    return;
  }

  function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }

  function button(text, action, label = text, className = '') {
    const item = element('button', 'manage-button ' + className, text);
    item.type = 'button';
    item.setAttribute('aria-label', label);
    item.addEventListener('click', action);
    return item;
  }

  function detailLink(farm) {
    const link = element('a', 'manage-button', '详情');
    link.href = 'farm.html?id=' + encodeURIComponent(farm.id);
    link.setAttribute('aria-label', '查看 ' + farm.name);
    return link;
  }

  function mapLink(farm) {
    const route = new URLSearchParams({ province: farm.provinceCode, farm: farm.id });
    if (farm.cityCode) route.set('city', farm.cityCode);
    if (farm.districtCode) route.set('district', farm.districtCode);
    return 'index.html#' + route.toString();
  }

  function setMessage(target, text) {
    target.textContent = text;
    target.hidden = !text;
  }

  function notice(text, farm, isError = false) {
    const box = get('manage-notice');
    const link = get('notice-map');
    get('manage-message').textContent = text;
    if (farm) link.href = mapLink(farm);
    link.hidden = !farm;
    box.classList.toggle('is-error', isError);
    box.hidden = false;
  }

  function numberCell(label, value, unit) {
    const list = element('dl', 'ledger-number');
    const number = element('dd', '', operations.format(value));
    if (Number.isFinite(value)) number.append(element('small', '', ' ' + unit));
    list.append(element('dt', '', label), number);
    return list;
  }

  function renderRow(farm) {
    const row = element('li', 'ledger-row');
    row.dataset.farmId = farm.id;
    const identity = element('div', 'ledger-farm');
    const cover = farm.photos[0];
    if (cover) {
      const img = element('img');
      img.src = cover.src;
      img.alt = '';
      img.loading = 'lazy';
      identity.append(img);
    }
    const info = element('div');
    const title = element('strong', '', farm.name);
    const grade = element('span', 'farm-grade');
    operations.setGradeBadge(grade, farm.operations.grade);
    info.append(title, grade, element('small', '', farm.region.join(' / ')));
    identity.append(info);
    const actions = element('div', 'ledger-actions');
    if (farm.archived) {
      actions.append(button('恢复', event => restore(farm, event.currentTarget), '恢复 ' + farm.name));
    } else {
      actions.append(detailLink(farm),
        button('编辑', () => openEditor(farm), '编辑 ' + farm.name),
        button('删除', () => openArchive(farm), '删除 ' + farm.name, 'ledger-delete'));
    }
    row.append(identity, numberCell('面积', farm.operations.area, '亩'),
      numberCell('饲料库存', farm.operations.stock.feed, '包'),
      numberCell('牛蛙库存', farm.operations.stock.frog, '斤'), actions);
    return row;
  }

  function renderLedger() {
    const farms = store.list();
    const archivedCount = farms.filter(farm => farm.archived).length;
    get('active-total').textContent = farms.length - archivedCount;
    get('deleted-total').textContent = archivedCount;
    const query = search.value.trim().toLowerCase();
    const matches = farms.filter(farm => farm.archived === deleted
      && [farm.name, farm.address, ...farm.region].some(text => text.toLowerCase().includes(query)))
      .sort((left, right) => Number(left.example) - Number(right.example));
    const focusLabel = document.activeElement?.closest('.ledger-row') && document.activeElement.getAttribute('aria-label');
    ledger.replaceChildren(...matches.map(renderRow));
    if (focusLabel) {
      [...ledger.querySelectorAll('[aria-label]')]
        .find(item => item.getAttribute('aria-label') === focusLabel)?.focus({ preventScroll: true });
    }
    setMessage(get('ledger-empty'), matches.length ? ''
      : query ? '没有找到匹配的场地。' : deleted ? '暂无已删除场地。' : '暂无在管场地，可以新增一个场地。');
  }

  function selectView(isDeleted) {
    deleted = isDeleted;
    activeTab.setAttribute('aria-pressed', String(!deleted));
    deletedTab.setAttribute('aria-pressed', String(deleted));
    renderLedger();
  }

  function setOptions(control, rows, placeholder, value = '') {
    control.replaceChildren(new Option(placeholder, ''), ...rows.map(item => new Option(item.name, item.code)));
    control.value = rows.some(item => item.code === value) ? value : '';
  }

  function setDistrict(value = '') {
    const province = provinces.find(item => item.code === fields.province.value);
    const city = province?.cities.find(item => item.code === fields.city.value);
    const districts = city?.districts ?? province?.districts ?? [];
    let placeholder = '请选择区县';
    if (!province) placeholder = '先选省份';
    else if (!districts.length) placeholder = fields.city.required && !city ? '先选城市' : '登记到当前地区';
    setOptions(fields.district, districts, placeholder, value);
    fields.district.disabled = districts.length === 0;
  }

  function setCity(cityCode = '', districtCode = '') {
    const province = provinces.find(item => item.code === fields.province.value);
    const cities = province?.cities ?? [];
    const direct = Boolean(province?.districts.length);
    const placeholder = province ? (direct ? '直接选择区县' : cities.length ? '请选择城市' : '登记到当前地区') : '先选省份';
    setOptions(fields.city, cities, placeholder, cityCode);
    fields.city.disabled = cities.length === 0;
    fields.city.required = cities.length > 0 && !direct;
    setDistrict(districtCode);
  }

  function setBusy() {
    const busy = saving || validatingPhotos;
    saveButton.disabled = busy;
    photoFiles.disabled = busy;
    monthInput.disabled = saving;
    get('close-editor').disabled = saving;
    get('cancel-editor').disabled = saving;
    saveButton.textContent = saving ? '正在保存…' : '保存场地';
  }

  function renderPhotos() {
    photoList.replaceChildren(...draft.photos.map((photo, index) => {
      const tile = element('li', 'photo-tile');
      const image = element('img');
      image.src = photo.src;
      image.alt = '场地图片 ' + (index + 1);
      const captionField = element('label', 'entry-field photo-caption');
      const caption = element('input');
      caption.maxLength = 80;
      caption.value = photo.caption ?? '';
      caption.setAttribute('aria-label', '照片说明 ' + (index + 1));
      caption.addEventListener('input', () => { photo.caption = caption.value; });
      captionField.append(element('span', '', '照片说明'), caption);
      const actions = element('div', 'photo-tile-actions');
      if (index === 0) actions.append(element('span', 'photo-cover', '封面'));
      else actions.append(button('设为封面', () => {
        if (saving) return;
        draft.photos.unshift(draft.photos.splice(index, 1)[0]);
        renderPhotos();
      }, '设图片 ' + (index + 1) + ' 为封面'));
      actions.append(button('移除', () => {
        if (saving) return;
        const [removed] = draft.photos.splice(index, 1);
        if (removed.file) URL.revokeObjectURL(removed.src);
        renderPhotos();
      }, '移除图片 ' + (index + 1), 'photo-remove'));
      tile.append(image, captionField, actions);
      return tile;
    }));
  }

  function fieldNumber(field) {
    return field.value === '' ? null : field.valueAsNumber;
  }

  function rememberSales() {
    draft.salesEdits.set(draft.month, { feed: fieldNumber(fields.feedSold), frog: fieldNumber(fields.frogSold) });
  }

  function showMonth(month) {
    draft.month = month;
    monthInput.value = month;
    const values = draft.salesEdits.get(month) ?? draft.savedSales[month];
    fields.feedSold.value = values?.feed ?? '';
    fields.frogSold.value = values?.frog ?? '';
  }

  function openEditor(farm) {
    form.reset();
    const month = operations.getMonth();
    const record = farm?.operations ?? operations.exampleRecord();
    draft = {
      id: farm?.id ?? crypto.randomUUID(), revision: farm?.revision ?? 0,
      savedSales: record.sales, salesEdits: new Map(),
      photos: (farm?.photos ?? []).map(photo => ({ ...photo })),
    };
    get('editor-title').textContent = farm ? '编辑场地' : '新增场地';
    fields.name.value = farm?.name ?? '';
    fields.address.value = farm?.address ?? '';
    setOptions(fields.province, provinces, '请选择省份', farm?.provinceCode);
    setCity(farm?.cityCode, farm?.districtCode);
    fields.area.value = record.area ?? '';
    fields.grade.value = record.grade;
    fields.feedStock.value = record.stock.feed ?? '';
    fields.frogStock.value = record.stock.frog ?? '';
    showMonth(month);
    setMessage(get('editor-error'), '');
    setMessage(get('photo-error'), '');
    renderPhotos();
    editor.showModal();
    fields.name.focus();
  }

  async function addPhotos() {
    const files = Array.from(photoFiles.files);
    photoFiles.value = '';
    setMessage(get('photo-error'), '');
    if (!files.length || !draft) return;
    if (draft.photos.length + files.length > 8) {
      setMessage(get('photo-error'), '每个场地最多保存 8 张图片，请减少本次选择。');
      return;
    }
    const target = draft;
    const candidates = [];
    validatingPhotos = true;
    setBusy();
    try {
      for (const file of files) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
          throw new Error('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。');
        }
        const src = URL.createObjectURL(file);
        candidates.push({ file, src });
        const img = new Image();
        img.src = src;
        await img.decode();
      }
      if (target !== draft || !editor.open) {
        candidates.forEach(photo => URL.revokeObjectURL(photo.src));
        return;
      }
      target.photos.push(...candidates);
      renderPhotos();
    } catch {
      candidates.forEach(photo => URL.revokeObjectURL(photo.src));
      if (target === draft) setMessage(get('photo-error'), '图片未能打开。请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。');
    } finally {
      validatingPhotos = false;
      setBusy();
    }
  }

  async function save(event) {
    event.preventDefault();
    if (!draft || saving || validatingPhotos) return;
    rememberSales();
    const input = {
      revision: draft.revision,
      name: fields.name.value,
      address: fields.address.value,
      provinceCode: fields.province.value,
      cityCode: fields.city.value,
      districtCode: fields.district.value,
      photos: draft.photos.map(photo => ({ id: photo.id ?? null, caption: photo.caption ?? '' })),
      operations: {
        month: draft.month, grade: fields.grade.value, area: fieldNumber(fields.area),
        feedStock: fieldNumber(fields.feedStock), frogStock: fieldNumber(fields.frogStock),
        salesEdits: Object.fromEntries(draft.salesEdits),
      },
    };
    const upload = new FormData();
    upload.append('farm', JSON.stringify(input));
    for (const photo of draft.photos) {
      if (photo.file) upload.append('image', photo.file, photo.file.name);
    }
    setMessage(get('editor-error'), '');
    saving = true;
    setBusy();
    try {
      await store.save(draft.id, upload);
      try { operations.setMonth(draft.month); } catch { /* The saved data stays in the local service. */ }
      const saved = store.find(draft.id);
      search.value = '';
      selectView(false);
      notice(saved.name + '已保存。', saved);
      editor.close();
    } catch (error) {
      setMessage(get('editor-error'), error.message);
    } finally {
      saving = false;
      setBusy();
    }
  }

  function openArchive(farm) {
    archiveFarm = farm;
    get('archive-name').textContent = farm.name;
    setMessage(get('archive-error'), '');
    archive.showModal();
  }

  async function restore(farm, control) {
    control.disabled = true;
    try {
      await store.setArchived(farm, false);
      notice(farm.name + '已恢复。', store.find(farm.id));
      deletedTab.focus();
    } catch (error) {
      notice(error.message, null, true);
      control.disabled = false;
    }
  }

  const confirmArchive = get('confirm-archive');
  const cancelArchive = get('cancel-archive');
  get('archive-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!archiveFarm || confirmArchive.disabled) return;
    confirmArchive.disabled = cancelArchive.disabled = true;
    try {
      await store.setArchived(archiveFarm, true);
      notice(archiveFarm.name + '已移到「已删除」。');
      archive.close();
      activeTab.focus();
    } catch (error) {
      setMessage(get('archive-error'), error.message);
    } finally {
      confirmArchive.disabled = cancelArchive.disabled = false;
    }
  });
  archive.addEventListener('cancel', event => { if (confirmArchive.disabled) event.preventDefault(); });
  cancelArchive.addEventListener('click', () => archive.close());

  const newFarm = get('new-farm');
  newFarm.addEventListener('click', () => openEditor());
  newFarm.disabled = false;
  activeTab.addEventListener('click', () => selectView(false));
  deletedTab.addEventListener('click', () => selectView(true));
  search.addEventListener('input', renderLedger);
  fields.province.addEventListener('change', () => setCity());
  fields.city.addEventListener('change', () => setDistrict());
  monthInput.addEventListener('change', () => {
    if (!draft) return;
    const nextMonth = monthInput.value;
    const invalid = [fields.feedSold, fields.frogSold].find(field => !field.validity.valid);
    if (!operations.validMonth(nextMonth) || invalid) {
      monthInput.value = draft.month;
      invalid?.reportValidity();
      return;
    }
    rememberSales();
    showMonth(nextMonth);
  });
  photoFiles.addEventListener('change', addPhotos);
  form.addEventListener('submit', save);
  get('cancel-editor').addEventListener('click', () => editor.close());
  get('close-editor').addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  editor.addEventListener('close', () => {
    draft?.photos.filter(photo => photo.file).forEach(photo => URL.revokeObjectURL(photo.src));
    draft = undefined;
    if (location.search) history.replaceState(null, '', 'manage.html');
  });
  store.subscribe(renderLedger);
  get('farm-ledger').hidden = false;
  renderLedger();

  const editId = new URLSearchParams(location.search).get('edit');
  const farmToEdit = editId && store.find(editId);
  if (farmToEdit && !farmToEdit.archived) {
    openEditor(farmToEdit);
    if (location.hash === '#photos') {
      photoFiles.scrollIntoView({ block: 'nearest' });
      photoFiles.focus({ preventScroll: true });
    }
  }
})();
