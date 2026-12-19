export function parseUsageCsv(csvText) {
  const lines = csvText.split('\n');
  const headers = lines[0].split(',').map(h => h.trim());
  const records = [];
  
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    
    const values = line.split(',');
    const record = {};
    for (let j = 0; j < headers.length; j++) {
      record[headers[j]] = values[j]?.trim() || '';
    }
    records.push(record);
  }
  
  return records;
}

export function parseBillingJson(rawJson) {
  let data;
  try {
    data = JSON.parse(rawJson);
  } catch (e) {
    data = {};
  }
  
  if (data === null) {
    return [];
  }
  
  if (Array.isArray(data)) {
    return data.map(item => ({
      ...item,
      normalizedRegion: normalizeRegionCode(item.region)
    }));
  }
  
  return [{
    ...data,
    normalizedRegion: normalizeRegionCode(data.region)
  }];
}

const REGION_MAP = {
  'us-east-1': 'us-east',
  'us-east-2': 'us-east',
  'us-west-1': 'us-west',
  'us-west-2': 'us-west',
  'eu-west-1': 'eu',
  'eu-west-2': 'eu',
  'eu-central-1': 'eu',
  'ap-southeast-1': 'apac',
  'ap-southeast-2': 'apac',
  'ap-northeast-1': 'apac'
};

export function normalizeRegionCode(region) {
  if (region === undefined || region === null || region === '') {
    return 'unknown';
  }
  if (Object.hasOwn(REGION_MAP, region)) {
    return REGION_MAP[region];
  }

  const regionPattern = /^([a-z]{2})-([a-z]+)-(\d+)$/;
  if (regionPattern.test(region)) {
    const match = region.match(regionPattern);
    if (match !== null) {
      return match[1];
    }
  }

  return 'other';
}