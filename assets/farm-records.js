(() => {
  'use strict';

  const server = typeof module === 'object' && module.exports;
  const operations = server ? require('./operations.js') : window.FrogOperations;
  const maxPhotos = 8;
  const maxPhotoSize = 10 * 1024 * 1024;

  class RecordError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  function fail(status, message) {
    throw new RecordError(status, message);
  }

  function locationNames(provinces, { provinceCode, cityCode, districtCode }) {
    const province = provinces.get(provinceCode);
    if (!province) fail(400, '请选择省份。');
    const city = province.cities.find(item => item.code === cityCode);
    if (!city && (cityCode || (province.cities.length && !province.districts.length))) {
      fail(400, '请选择该省份的城市。');
    }
    const districts = city?.districts ?? province.districts;
    const district = districts.find(item => item.code === districtCode);
    if (!district && (districtCode || districts.length)) fail(400, '请选择对应的区县。');
    return [...new Set([province.name, city?.name, district?.name].filter(Boolean))];
  }

  function verifyRevision(row, revision, label = '场地资料') {
    if (revision !== (row?.revision ?? 0)) fail(409, label + '刚刚更新。请重新打开表单，核对后再保存。');
  }

  function requireNewId(id, label) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) fail(400, label + '编号无效，请重新新增。');
  }

  function requireFarm(row, revision, active = true) {
    if (!row) fail(404, '找不到这个场地。');
    verifyRevision(row, revision);
    if (active && row.archived) fail(409, '该场地已删除，请恢复后再编辑。');
  }

  function requireNoteFarm(farm) {
    if (!farm) fail(404, '找不到这个场地。');
    if (farm.archived) fail(409, '该场地已删除，请恢复后再查看和编辑事项。');
  }

  function textField(value, label, limit, required = false) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (required && !text) fail(400, '请填写' + label + '。');
    if (text.length > limit) fail(400, label + '最多可填写 ' + limit + ' 个字。');
    return text;
  }

  function validated(validator) {
    try { return validator(); }
    catch (error) { fail(400, error.message); }
  }

  function editedPerson(previous, input, findFarm) {
    const previousIds = previous?.farmIds ?? [];
    if (!Array.isArray(input.farmIds) || input.farmIds.some(farmId => typeof farmId !== 'string')) {
      fail(400, '请核对关联场地。');
    }
    const farmIds = new Set(input.farmIds);
    for (const farmId of farmIds) {
      const farm = findFarm(farmId);
      if (!farm || (farm.archived && !previousIds.includes(farmId))) {
        fail(400, '关联场地已变动，请重新打开表单选择。');
      }
    }
    for (const farmId of previousIds) {
      if (findFarm(farmId)?.archived) farmIds.add(farmId);
    }
    const { age, monthlySalary } = input;
    if (age !== null && (!Number.isInteger(age) || age < 0 || age > 150)) {
      fail(400, '年龄请填写 0 到 150 之间的整数，或留空。');
    }
    return {
      name: textField(input.name, '姓名', 60, true),
      role: textField(input.role, '职务', 80),
      work: textField(input.work, '工作内容', 800),
      age,
      monthlySalary: monthlySalary === null ? null : validated(() => operations.requireAmount(monthlySalary, 0.01)),
      farmIds: [...farmIds],
    };
  }

  function editedNote(input) {
    const { date, status } = input;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-')) {
      fail(400, '请选择有效的事项日期。');
    }
    const day = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
      fail(400, '请选择有效的事项日期。');
    }
    if (!['recorded', 'pending', 'completed'].includes(status)) fail(400, '请核对事项状态。');
    return {
      title: textField(input.title, '事项标题', 100, true),
      details: textField(input.details, '事项详情', 3000),
      date,
      status,
    };
  }

  function editedOperations(previous, input) {
    if (!input || !operations.validMonth(input.month)) fail(400, '请选择有效的销量月份。');
    const amount = (value, step) => value === null ? null : operations.requireAmount(value, step);
    return validated(() => {
      const next = {
        area: amount(input.area, 0.01),
        grade: operations.requireGrade(input.grade),
        stock: { feed: amount(input.feedStock, 1), frog: amount(input.frogStock, 0.01) },
        sales: { ...previous.sales },
      };
      const salesEdits = input.salesEdits ?? { [input.month]: { feed: input.feedSold, frog: input.frogSold } };
      if (!salesEdits || typeof salesEdits !== 'object' || Array.isArray(salesEdits)) throw new Error('请核对销量数据。');
      for (const [month, values] of Object.entries(salesEdits)) {
        if (!operations.validMonth(month) || !values) throw new Error('请选择有效的销量月份。');
        const monthly = { feed: amount(values.feed, 1), frog: amount(values.frog, 0.01) };
        if (monthly.feed === null && monthly.frog === null) delete next.sales[month];
        else next.sales[month] = monthly;
      }
      return next;
    });
  }

  function editedFarm(previous, input, uploads, provinces) {
    const details = {
      name: textField(input.name, '场地名称', 80, true),
      address: textField(input.address, '详细地址', 240),
      provinceCode: input.provinceCode, cityCode: input.cityCode, districtCode: input.districtCode,
    };
    locationNames(provinces, details);
    if (![details.cityCode, details.districtCode].every(code => typeof code === 'string')) {
      fail(400, '请核对所选城市和区县。');
    }
    if (!Array.isArray(input.photos) || input.photos.length > maxPhotos) fail(400, '请核对本次上传的图片。');
    const selection = input.photos.map(photo => photo === null || typeof photo === 'string' ? { id: photo } : photo);
    if (selection.some(photo => !photo || (photo.id !== null && typeof photo.id !== 'string'))
        || selection.filter(photo => photo.id === null).length !== uploads.length) fail(400, '请核对本次上传的图片。');
    const kept = selection.map(photo => photo.id).filter(id => id !== null);
    const existing = new Map((previous?.photos ?? []).map(photo => [photo.id, photo]));
    if (new Set(kept).size !== kept.length || kept.some(id => !existing.has(id))) {
      fail(400, '场地照片已变动，请重新打开表单。');
    }
    let index = 0;
    const photos = selection.map(({ id, caption }) => {
      const photo = id === null ? uploads[index++] : existing.get(id);
      return caption === undefined ? photo : { ...photo, caption: textField(caption, '照片说明', 80) };
    });
    return {
      ...details, photos,
      operations: editedOperations(previous?.operations ?? operations.exampleRecord(), input.operations),
      example: previous?.example ?? false,
    };
  }

  const api = { RecordError, fail, maxPhotos, maxPhotoSize, locationNames, verifyRevision, requireNewId, requireFarm,
    requireNoteFarm, validated, editedFarm, editedPerson, editedNote };
  if (server) module.exports = api;
  else window.FarmRecords = api;
})();
