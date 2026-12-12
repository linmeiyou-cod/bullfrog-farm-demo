(() => {
  'use strict';

  window.mountFarmNotes = farmId => {
    const store = window.FarmStore;
    if (!store.enabled) return;

    const get = id => document.getElementById(id);
    const list = get('notes-list');
    const template = get('note-template');
    const add = get('add-note');
    const history = get('notes-history');
    const search = get('notes-search');
    const empty = get('notes-empty');
    const pendingCount = get('notes-pending');
    const message = get('notes-message');
    const dialog = get('note-editor');
    const form = get('note-form');
    const title = get('note-title');
    const date = get('note-date');
    const details = get('note-details');
    const followUp = get('note-follow-up');
    const save = get('save-note');
    const close = get('close-note');
    const cancel = get('cancel-note');
    const errorMessage = get('note-error');
    const chinaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
    const channel = typeof BroadcastChannel === 'function'
      ? new BroadcastChannel('farm-notes-changed:' + new URL('./', location.href).pathname + ':' + farmId) : null;
    const previewCount = 3;
    const statusLabels = { pending: '待跟进', completed: '已完成' };
    let notes = [];
    let version = -1;
    let showAll = false;
    let draft;

    function setMessage(target, text, isError = false) {
      target.textContent = text;
      target.classList.toggle('is-error', isError);
      target.hidden = !text;
    }

    function renderRow(note, expanded) {
      const row = template.content.cloneNode(true);
      row.querySelector('.note-row').dataset.status = note.status;
      const dateLabel = row.querySelector('[data-note-date]');
      dateLabel.dateTime = dateLabel.textContent = note.date;
      const status = row.querySelector('[data-note-status]');
      status.dataset.status = note.status;
      status.textContent = statusLabels[note.status] ?? '';
      status.hidden = !status.textContent;

      const text = row.querySelector('details');
      text.dataset.noteId = note.id;
      text.open = expanded.has(note.id);
      row.querySelector('[data-note-title]').textContent = note.title;
      const preview = row.querySelector('[data-note-preview]');
      preview.textContent = note.details;
      preview.hidden = !note.details;
      row.querySelector('[data-note-description]').textContent = note.details || '暂无详情';

      const edit = row.querySelector('[data-note-edit]');
      edit.setAttribute('aria-label', '编辑事项 ' + note.title);
      edit.addEventListener('click', () => openEditor(note));
      const complete = row.querySelector('[data-note-complete]');
      if (note.status === 'pending') {
        complete.hidden = false;
        complete.setAttribute('aria-label', '标为完成 ' + note.title);
        complete.addEventListener('click', () => completeNote(note, complete));
      }
      return row;
    }

    function renderNotes() {
      const pending = notes.filter(note => note.status === 'pending').length;
      pendingCount.textContent = '待跟进 ' + pending + ' 条';
      pendingCount.hidden = pending === 0;
      history.hidden = notes.length <= previewCount;
      history.textContent = showAll ? '收起' : '查看全部';
      history.setAttribute('aria-expanded', String(showAll));
      get('notes-search-field').hidden = !showAll;

      const sorted = [...notes].sort((a, b) =>
        Number(b.status === 'pending') - Number(a.status === 'pending') || b.date.localeCompare(a.date));
      const query = showAll ? search.value.trim().toLowerCase() : '';
      const visible = showAll
        ? sorted.filter(note => [note.title, note.details].some(text => text.toLowerCase().includes(query)))
        : sorted.slice(0, previewCount);
      const expanded = new Set([...list.querySelectorAll('details[open]')].map(text => text.dataset.noteId));
      list.replaceChildren(...visible.map(note => renderRow(note, expanded)));
      empty.textContent = query ? '没有找到匹配的事项。' : '这个场地还没有记录事项。';
      empty.hidden = visible.length > 0;
    }

    function accept(snapshot) {
      if (snapshot.version <= version) return;
      version = snapshot.version;
      notes = snapshot.notes;
      renderNotes();
    }

    async function refresh() {
      if (store.find(farmId)?.archived) return;
      try {
        accept(await store.notes(farmId));
        if (add.disabled) setMessage(message, '');
        add.disabled = false;
      } catch {
        if (version < 0) setMessage(message, '重要事项暂时无法读取，请刷新页面。', true);
      }
    }

    function writeError(error, target) {
      if (error.status === 409) refresh();
      setMessage(target, error.status ? error.message : '连接已中断，请刷新页面核对保存结果。', true);
    }

    async function writeNote(id, input) {
      const snapshot = await store.saveNote(farmId, id, input);
      accept(snapshot);
      channel?.postMessage(snapshot.version);
    }

    function focusNote(id) {
      const summary = list.querySelector('[data-note-id="' + id + '"] summary');
      (summary || add).focus({ preventScroll: true });
    }

    function openEditor(note) {
      draft = note ?? { id: crypto.randomUUID(), revision: 0, status: 'recorded' };
      get('note-editor-title').textContent = note ? '编辑重要事项' : '记录重要事项';
      title.value = note?.title ?? '';
      date.value = note?.date ?? chinaDate.format(new Date());
      details.value = note?.details ?? '';
      followUp.checked = draft.status === 'pending';
      setMessage(errorMessage, '');
      dialog.showModal();
      title.focus();
    }

    async function completeNote(note, button) {
      button.disabled = true;
      try {
        await writeNote(note.id, { ...note, status: 'completed' });
        setMessage(message, '事项已标为完成。');
        focusNote(note.id);
      } catch (error) {
        writeError(error, message);
      } finally {
        button.disabled = false;
      }
    }

    get('farm-notes').hidden = false;
    add.addEventListener('click', () => openEditor());
    history.addEventListener('click', () => {
      showAll = !showAll;
      if (!showAll) search.value = '';
      renderNotes();
    });
    search.addEventListener('input', renderNotes);
    close.addEventListener('click', () => dialog.close());
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled || !draft) return;
      const { id, revision } = draft;
      const status = followUp.checked ? 'pending' : (draft.status === 'completed' ? 'completed' : 'recorded');
      const input = { revision, title: title.value, date: date.value, details: details.value, status };
      const fields = get('note-fields');
      save.disabled = close.disabled = cancel.disabled = fields.disabled = true;
      setMessage(errorMessage, '');
      try {
        await writeNote(id, input);
        dialog.close();
        setMessage(message, revision ? '事项修改已保存。' : '事项已保存。');
        focusNote(id);
      } catch (error) {
        writeError(error, errorMessage);
      } finally {
        save.disabled = close.disabled = cancel.disabled = fields.disabled = false;
      }
    });

    if (channel) channel.onmessage = event => { if (event.data > version) refresh(); };
    store.subscribe(refresh);
    window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
    refresh();
  };
})();
