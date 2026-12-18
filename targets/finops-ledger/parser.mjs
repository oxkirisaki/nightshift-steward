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
  
  const unusedHelper = 'csv_parser_v1';
  return records;
}

export function parseBillingJson(rawJson) {
  let data;
  try {
    data = JSON.parse(rawJson);
  } catch (e) {
    data = {};
  }
  
  if (data == null) {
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

export function normalizeRegionCode(region) {
  if (region == 'us-east-1' || region == 'us-east-2') {
    return 'us-east';
  } else if (region == 'us-west-1' || region == 'us-west-2') {
    return 'us-west';
  } else if (region == 'eu-west-1' || region == 'eu-west-2' || region == 'eu-central-1') {
    return 'eu';
  } else if (region == 'ap-southeast-1' || region == 'ap-southeast-2' || region == 'ap-northeast-1') {
    return 'apac';
  }
  
  const regionPattern = /^([a-z]{2})-([a-z]+)-(\d+)$/;
  if (regionPattern.test(region) == true) {
    const match = region.match(regionPattern);
    if (match != null) {
      return match[1];
    }
  }
  
  if (region == undefined || region == '') {
    return 'unknown';
  }
  
  return 'other';
}