(async () => {
  'use strict';

  const store = window.FarmStore;
  if (!await store.ready) return;
  const photoStack = document.getElementById('photo-stack');
  const photoEmpty = document.getElementById('photo-empty');

  function mapReturnLink(farm) {
    const mapUrl = new URL('index.html', location.href);
    const region = new URLSearchParams();
    if (farm.provinceCode) region.set('province', farm.provinceCode);
    if (farm.cityCode) region.set('city', farm.cityCode);
    if (farm.districtCode) region.set('district', farm.districtCode);
    region.set('farm', farm.id);
    mapUrl.hash = region.toString();
    return mapUrl.href;
  }

  function renderPhotos(photos) {
    photoStack.replaceChildren();
    photoEmpty.hidden = photos.length > 0;
    for (const photo of photos) {
      const frame = document.createElement('figure');
      frame.className = 'site-photo';
      const image = document.createElement('img');
      image.alt = photo.alt || photo.caption || '场地照片';
      image.addEventListener('load', () => { image.dataset.ready = ''; }, { once: true });
      image.addEventListener('error', () => {
        const empty = document.createElement('p');
        empty.className = 'photo-empty';
        empty.textContent = '场地图片暂时无法显示';
        image.replaceWith(empty);
      }, { once: true });
      image.src = photo.src;

      const caption = document.createElement('figcaption');
      caption.textContent = photo.caption || '场地照片';
      if (photo.example) {
        const badge = document.createElement('span');
        badge.className = 'photo-example';
        badge.textContent = '示意图';
        caption.append(badge);
      }
      frame.append(image, caption);
      photoStack.append(frame);
    }
  }

  function showFarm() {
    const farm = store.find(id);
    const available = Boolean(farm && !farm.archived);
    document.getElementById('detail-unavailable').hidden = available;
    document.getElementById('farm-detail').hidden = !available;
    if (!available) return;
    const region = farm.region || [farm.provinceCode, farm.cityCode, farm.districtCode]
      .map(code => window.DEMO_AREA_NAMES[code]).filter(Boolean);
    document.title = farm.name + '｜养殖场详情';
    document.getElementById('return-to-map').href = mapReturnLink(farm);
    const editorLink = 'manage.html?edit=' + encodeURIComponent(id);
    document.getElementById('edit-farm-link').href = editorLink;
    document.getElementById('edit-photos-link').href = editorLink + '#photos';
    document.getElementById('detail-region').textContent = [...new Set(region)].join(' / ');
    document.getElementById('detail-title').textContent = farm.name;
    document.getElementById('detail-address').textContent = farm.address || '待填写';
    const photoKey = JSON.stringify(farm.photos || []);
    if (photoKey !== renderedPhotos) {
      renderedPhotos = photoKey;
      renderPhotos(farm.photos || []);
    }
    if (!mounted) {
      mounted = true;
      window.mountFarmPeople(id);
      window.mountFarmOperations(farm);
      window.mountFarmNotes(id);
    }
  }

  const id = new URLSearchParams(location.search).get('id') ?? 'JY-01';
  let mounted = false;
  let renderedPhotos;
  store.subscribe(showFarm);
  showFarm();
})();
