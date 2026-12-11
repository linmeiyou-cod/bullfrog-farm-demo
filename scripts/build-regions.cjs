'use strict';

const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const project = join(__dirname, '..');
const webRoot = existsSync(join(project, 'dist', 'index.html')) ? join(project, 'dist') : project;

function mapFeatures(code) {
  const path = join(webRoot, 'assets', 'maps', code + '.js');
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const start = text.indexOf('{"type":"FeatureCollection"');
  return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)).features.map(feature => feature.properties);
}

function regionsFor(features, level) {
  return features.filter(item => item.level === level && item.name)
    .map(item => ({ code: String(item.adcode), name: item.name }));
}

const provinces = regionsFor(mapFeatures('100000'), 'province').map(province => {
  const features = mapFeatures(province.code);
  const cities = regionsFor(features, 'city').map(city => ({
    ...city, districts: regionsFor(mapFeatures(city.code), 'district'),
  }));
  return { ...province, cities, districts: regionsFor(features, 'district') };
});

writeFileSync(join(webRoot, 'assets', 'regions.json'), JSON.stringify(provinces) + '\n', 'utf8');
