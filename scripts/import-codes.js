require('dotenv').config();
const fs=require('node:fs');
const path=require('node:path');
const {db,previewCodeArchive,commitCodeImport}=require('../server');

const args=process.argv.slice(2);
const commit=args.includes('--commit');
const file=args.find(arg=>arg!=='--commit');
if(!file) {
  console.error('Usage: node scripts/import-codes.js <codes.zip> [--commit]');
  db.close();process.exit(2);
}
let bytes;
try { bytes=fs.readFileSync(path.resolve(file)); }
catch { console.error('Could not read the ZIP file.');db.close();process.exit(2); }
let preview;
try { preview=previewCodeArchive(bytes,path.basename(file),{ignoreAvailableCodes:true}); }
catch { console.error('Could not read the ZIP. It must contain valid CSV or Excel code files.');db.close();process.exit(2); }
console.log(JSON.stringify({files:preview.files,...preview.summary,valid:preview.valid},null,2));
if(!preview.valid) {
  console.error('No codes were imported. Resolve the preview mismatches first.');db.close();process.exit(1);
}
if(!commit) {
  console.log('Preview only. Add --commit after reviewing and approving the import.');db.close();process.exit(0);
}
try {
  commitCodeImport(preview,bytes);
  console.log(`Imported ${preview.summary.totalRows} available codes; the source ZIP was stored in the private archive directory.`);
} catch {
  console.error('Import failed. No coupon values were written to the console.');db.close();process.exit(1);
}
db.close();
