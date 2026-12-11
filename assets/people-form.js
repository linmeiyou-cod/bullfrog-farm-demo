(() => {
  'use strict';

  window.mountFarmPeople = farmId => {
    const get = id => document.getElementById(id);
    const store = window.FarmStore;
    const list = get('person-list');
    const template = get('person-template');
    const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
    const add = get('add-person');
    const message = get('people-message');
    const dialog = get('person-editor');
    const form = get('person-form');
    const assignments = get('person-assignments');
    const choice = get('person-choice');
    const name = get('person-name');
    const age = get('person-age');
    const role = get('person-role');
    const salary = get('person-salary');
    const work = get('person-work');
    const save = get('save-person');
    const cancel = get('cancel-person');
    const close = get('close-person');
    let records = [];
    let version = -1;
    let draft;

    function setMessage(target, text, error = false) {
      target.textContent = text;
      target.classList.toggle('is-error', error);
      target.hidden = !text;
    }

    function renderPeople() {
      const people = records.filter(person => person.farmIds.includes(farmId));
      get('people-count').textContent = people.length + ' 人';
      get('people-empty').hidden = people.length !== 0;
      list.replaceChildren(...people.map(person => {
        const row = template.content.cloneNode(true);
        row.querySelector('[data-name]').textContent = person.name;
        const years = Number.isInteger(person.age) ? person.age + ' 岁' : '';
        row.querySelector('[data-role-age]').textContent = [person.role, years].filter(Boolean).join(' · ') || '资料待补充';
        row.querySelector('[data-pay]').textContent = Number.isFinite(person.monthlySalary)
          ? number.format(person.monthlySalary) + ' 元/月' : '待填写';
        row.querySelector('[data-work]').textContent = person.work || '待填写';
        const edit = row.querySelector('[data-person-edit]');
        if (store.enabled) {
          edit.hidden = false;
          edit.setAttribute('aria-label', '编辑 ' + person.name);
          edit.addEventListener('click', () => openEditor(person));
        }
        return row;
      }));
    }

    if (!store.enabled) {
      records = window.DEMO_PEOPLE;
      renderPeople();
      return;
    }

    const channel = typeof BroadcastChannel === 'function'
      ? new BroadcastChannel('farm-people-changed:' + new URL('./', location.href).pathname) : null;

    function accept(snapshot) {
      if (snapshot.version <= version) return;
      version = snapshot.version;
      records = snapshot.people;
      renderPeople();
    }

    async function refresh() {
      try {
        accept(await store.people());
        if (add.disabled) setMessage(message, '');
        add.disabled = false;
      } catch {
        if (version < 0) setMessage(message, '人员资料暂时无法读取，请刷新页面。', true);
      }
    }

    function fill(person, linkHere) {
      draft = { id: person?.id ?? crypto.randomUUID(), revision: person?.revision ?? 0 };
      name.value = person?.name ?? '';
      age.value = person?.age ?? '';
      role.value = person?.role ?? '';
      salary.value = person?.monthlySalary ?? '';
      work.value = person?.work ?? '';
      const selected = new Set(person?.farmIds ?? []);
      if (linkHere) selected.add(farmId);
      const available = store.list().filter(farm => !farm.archived || selected.has(farm.id));
      assignments.replaceChildren(...available.map(farm => {
        const label = document.createElement('label');
        label.className = 'person-farm-choice';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = farm.id;
        checkbox.checked = selected.has(farm.id);
        checkbox.disabled = farm.archived;
        const title = document.createElement('span');
        title.textContent = farm.name;
        const region = document.createElement('small');
        region.textContent = farm.archived ? '已删除' : farm.region.join(' / ');
        title.append(region);
        label.append(checkbox, title);
        return label;
      }));
      setMessage(get('person-error'), '');
    }

    function openEditor(person) {
      const adding = !person;
      get('person-editor-title').textContent = adding ? '添加人员' : '编辑人员';
      get('person-choice-field').hidden = !adding;
      if (adding) {
        const candidates = records.filter(item => !item.farmIds.includes(farmId));
        choice.replaceChildren(new Option('新建人员', ''), ...candidates.map(item =>
          new Option([item.name, item.role].filter(Boolean).join(' · '), item.id)));
      }
      fill(person, adding);
      dialog.showModal();
      (adding ? choice : name).focus();
    }

    add.addEventListener('click', () => openEditor());
    choice.addEventListener('change', () => fill(records.find(person => person.id === choice.value), true));
    cancel.addEventListener('click', () => dialog.close());
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled) return;
      const input = {
        revision: draft.revision,
        name: name.value, role: role.value, work: work.value,
        age: age.value === '' ? null : age.valueAsNumber,
        monthlySalary: salary.value === '' ? null : salary.valueAsNumber,
        farmIds: [...assignments.querySelectorAll('input:checked')].map(input => input.value),
      };
      save.disabled = cancel.disabled = close.disabled = true;
      setMessage(get('person-error'), '');
      try {
        accept(await store.savePerson(draft.id, input));
        channel?.postMessage(version);
        dialog.close();
        setMessage(message, input.name.trim() + '的资料已保存。');
        add.focus();
      } catch (error) {
        if (error.status === 409) refresh();
        setMessage(get('person-error'), error.status ? error.message : '连接已中断，请刷新页面核对保存结果。', true);
      } finally {
        save.disabled = cancel.disabled = close.disabled = false;
      }
    });

    if (channel) channel.onmessage = event => { if (event.data > version) refresh(); };
    window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
    refresh();
  };
})();
