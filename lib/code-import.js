const path = require('node:path');
const { unzipSync, strFromU8 } = require('fflate');

const REQUIRED_TOTAL = 10007;
const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 25 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 100;

function parseCSV(input) {
  const rows=[]; let row=[],field='',quoted=false;
  for(let i=0;i<input.length;i++) {
    const ch=input[i];
    if(ch==='"') {
      if(quoted && input[i+1]==='"') {field+='"';i++;} else quoted=!quoted;
    } else if(ch===',' && !quoted) {row.push(field.trim());field='';}
    else if((ch==='\n'||ch==='\r') && !quoted) {
      if(ch==='\r' && input[i+1]==='\n') i++;
      row.push(field.trim()); if(row.some(Boolean)) rows.push(row); row=[];field='';
    } else field+=ch;
  }
  if(quoted) throw new Error('Malformed CSV');
  row.push(field.trim()); if(row.some(Boolean)) rows.push(row);
  return rows;
}

function xmlDecode(s) { return s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&'); }
function parseXlsx(buffer) {
  const zip=Buffer.from(buffer); let eocd=-1;
  for(let i=zip.length-22;i>=Math.max(0,zip.length-65558);i--) if(zip.readUInt32LE(i)===0x06054b50){eocd=i;break;}
  if(eocd<0) throw new Error('Invalid workbook');
  const entries=zip.readUInt16LE(eocd+10), centralOffset=zip.readUInt32LE(eocd+16); let offset=centralOffset,totalExpanded=0;
  if(entries>MAX_ARCHIVE_ENTRIES) throw new Error('Workbook has too many entries');
  for(let i=0;i<entries;i++) {
    if(zip.readUInt32LE(offset)!==0x02014b50) throw new Error('Invalid workbook directory');
    totalExpanded+=zip.readUInt32LE(offset+24); if(totalExpanded>MAX_EXPANDED_BYTES) throw new Error('Workbook is too large');
    offset+=46+zip.readUInt16LE(offset+28)+zip.readUInt16LE(offset+30)+zip.readUInt16LE(offset+32);
  }
  const files=unzipSync(new Uint8Array(buffer));
  const sheetPath=Object.keys(files).filter(k=>/^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
  if(!sheetPath) throw new Error('Workbook has no worksheet');
  const shared=files['xl/sharedStrings.xml']?Array.from(strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g),m=>Array.from(m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g),t=>xmlDecode(t[1])).join('')):[];
  return Array.from(strFromU8(files[sheetPath]).matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g),row=>{
    const values=[];
    for(const cell of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref=cell[1].match(/\br="([A-Z]+)\d+"/), type=cell[1].match(/\bt="([^"]+)"/), col=ref?Array.from(ref[1]).reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1:values.length;
      const v=cell[2].match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/), inline=cell[2].match(/<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/);
      let value='';
      if(type?.[1]==='s' && v) value=shared[Number(v[1])] ?? '';
      else if(type?.[1]==='inlineStr' && inline) value=Array.from(inline[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g),t=>xmlDecode(t[1])).join('');
      else if(v) value=xmlDecode(v[1]);
      values[col]=String(value).trim();
    }
    return values.map(v=>v ?? '');
  });
}

const normalize = s => String(s ?? '').normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('en-IN');
const normalizeHeader = s => normalize(s).replace(/[^a-z0-9]/g,'');
function offerFromFilename(filename, offers) {
  const f=path.basename(filename).normalize('NFKC').toLocaleLowerCase('en-IN');
  let pattern;
  if(/10\s*%/.test(f)) pattern=/10\s*%/;
  else if(/25\s*%/.test(f)) pattern=/25\s*%/;
  else if(/50\s*%/.test(f)) pattern=/50\s*%/;
  else if(/garlic\s*bread/.test(f)) pattern=/garlic\s*bread/;
  else if(/12|pizza/.test(f)) pattern=/12|pizza/;
  else if(/panino|melt|slice/.test(f)) pattern=/panino|melt|slice/;
  else return null;
  return offers.find(o=>pattern.test(o.name.toLocaleLowerCase('en-IN'))) || null;
}
function offerMap(offers) { return new Map(offers.map(o=>[normalize(o.name),o])); }
function columnIndex(headers, candidates) { return headers.findIndex(h=>candidates.includes(normalizeHeader(h).replace(/^\ufeff/,''))); }

function parseCsvFile(fileName, contents, offers, map) {
  const rows=parseCSV(contents.replace(/^\ufeff/,''));
  if(!rows.length) return {rows:[],invalid:0,unknown:[],allCodes:[]};
  const headers=rows[0];
  const codeIndex=columnIndex(headers,['code','couponcode']);
  const resolvedCodeIndex=codeIndex>=0?codeIndex:(headers.length>=3 && normalizeHeader(headers[0])==='#' && normalizeHeader(headers[1])==='code'?1:-1);
  const offerIndex=columnIndex(headers,['offername','offer','reward','rewardname']);
  if(resolvedCodeIndex<0 || resolvedCodeIndex>=headers.length) throw new Error('CSV file is missing a Code column');
  const fileOffer=offerIndex<0?offerFromFilename(fileName,offers):null;
  const parsed=[],allCodes=[]; let invalid=0; const unknown=new Set();
  for(const record of rows.slice(1)) {
    const code=String(record[resolvedCodeIndex] ?? '').trim();
    if(!record.some(Boolean)) continue;
    if(code) allCodes.push(code);
    const rawName=offerIndex>=0?String(record[offerIndex] ?? '').trim():fileOffer?.name || '';
    const offer=map.get(normalize(rawName));
    if(!code || record.length<headers.length) {invalid++;continue;}
    if(!offer) {unknown.add(rawName || path.basename(fileName));continue;}
    parsed.push({code,offerId:offer.id,offerName:offer.name});
  }
  return {rows:parsed,invalid,unknown:[...unknown],allCodes};
}

function readArchive(bytes, filename) {
  if(!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>MAX_ARCHIVE_BYTES) throw new Error('ZIP must be smaller than 10 MB');
  const zip=Buffer.from(bytes); let eocd=-1;
  for(let i=zip.length-22;i>=Math.max(0,zip.length-65558);i--) if(zip.readUInt32LE(i)===0x06054b50){eocd=i;break;}
  if(eocd<0) throw new Error('Upload is not a valid ZIP archive');
  const entries=zip.readUInt16LE(eocd+10), centralOffset=zip.readUInt32LE(eocd+16); let offset=centralOffset,totalExpanded=0;
  if(entries>MAX_ARCHIVE_ENTRIES) throw new Error('ZIP contains too many files');
  for(let i=0;i<entries;i++) {
    if(zip.readUInt32LE(offset)!==0x02014b50) throw new Error('Invalid ZIP directory');
    totalExpanded+=zip.readUInt32LE(offset+24); if(totalExpanded>MAX_EXPANDED_BYTES) throw new Error('Expanded ZIP is too large');
    offset+=46+zip.readUInt16LE(offset+28)+zip.readUInt16LE(offset+30)+zip.readUInt16LE(offset+32);
  }
  const files=unzipSync(new Uint8Array(bytes));
  const supported=Object.entries(files).filter(([name])=>/\.(csv|xlsx)$/i.test(name));
  if(!supported.length) throw new Error('ZIP must contain at least one CSV or XLSX file');
  if(supported.length>20) throw new Error('ZIP contains too many data files');
  return supported.map(([name,data])=>({name:path.basename(name),extension:path.extname(name).toLowerCase(),data:Buffer.from(data)}));
}

function previewCodeArchive(bytes, filename, offers, existingCodes, existingAvailable=0) {
  const canonical=offerMap(offers), parsed=[], candidates=[], unknown=new Set(); let invalidRows=0,totalRows=0;
  const files=readArchive(bytes,filename);
  for(const file of files) {
    let result;
    if(file.extension==='.csv') {
      const text=strFromU8(file.data);
      const csvRows=parseCSV(text.replace(/^\ufeff/,'')); totalRows+=Math.max(0,csvRows.length-1);
      result=parseCsvFile(file.name,text,offers,canonical);
    } else {
      const rows=parseXlsx(file.data);
      if(!rows.length) continue;
      totalRows+=Math.max(0,rows.length-1);
      const headers=rows[0], codeIndex=columnIndex(headers,['code','couponcode']), ci=codeIndex>=0?codeIndex:(headers.length>=3 && normalizeHeader(headers[0])==='#' && normalizeHeader(headers[1])==='code'?1:-1), oi=columnIndex(headers,['offername','offer','reward','rewardname']);
      if(ci<0 || ci>=headers.length) throw new Error('Workbook is missing a Code column');
      const fromFile=oi<0?offerFromFilename(file.name,offers):null;
      result={rows:[],invalid:0,unknown:[],allCodes:[]};
      for(const record of rows.slice(1)) {
        if(!record.some(Boolean)) continue;
        const code=String(record[ci]??'').trim(), raw=oi>=0?String(record[oi]??'').trim():fromFile?.name||'', offer=canonical.get(normalize(raw));
        if(code) result.allCodes.push(code);
        if(!code){result.invalid++;continue;} if(!offer){result.unknown.push(raw||file.name);continue;}
        result.rows.push({code,offerId:offer.id,offerName:offer.name});
      }
    }
    parsed.push(...result.rows); candidates.push(...result.allCodes); invalidRows+=result.invalid; result.unknown.forEach(v=>unknown.add(v));
  }
  const seen=new Set(), dbCodes=existingCodes instanceof Set?existingCodes:new Set(existingCodes||[]), counts=Object.fromEntries(offers.map(o=>[o.name,0]));
  let duplicateCount=0,existingCount=0;
  for(const code of candidates) {
    const key=code.toLocaleUpperCase('en-US');
    if(seen.has(key)) duplicateCount++; seen.add(key);
    if(dbCodes.has(key)) existingCount++;
  }
  for(const row of parsed) counts[row.offerName]++;
  const missingOffers=offers.filter(o=>counts[o.name]===0).map(o=>o.name);
  const mismatches=[];
  if(totalRows!==REQUIRED_TOTAL) mismatches.push(`Expected ${REQUIRED_TOTAL} code rows; found ${totalRows}.`);
  if(duplicateCount) mismatches.push(`Duplicate codes in upload: ${duplicateCount}.`);
  if(existingCount) mismatches.push(`Codes already in database: ${existingCount}.`);
  if(invalidRows) mismatches.push(`Invalid or blank code rows: ${invalidRows}.`);
  if(unknown.size) mismatches.push(`Unrecognized offer names: ${[...unknown].join(', ')}.`);
  if(missingOffers.length) mismatches.push(`Offers with no codes: ${missingOffers.join('; ')}.`);
  const summary={totalRows,counts,duplicateCount,existingCount,unknownOfferNames:[...unknown],invalidRows,missingOffers,availableCodesToReplace:existingAvailable,mismatches};
  const valid=mismatches.length===0 && parsed.length===REQUIRED_TOTAL;
  return {summary,valid,rows:parsed,files:files.map(f=>f.name)};
}

module.exports={REQUIRED_TOTAL,MAX_ARCHIVE_BYTES,previewCodeArchive,readArchive,parseCSV,parseXlsx};
