import { loadImage } from "@napi-rs/canvas";
import { getArtifact, sha256Of, type RevisionRecord, type StoredImageRef } from "./store";
import { SCHOOL_SHIPPING_VARIANT } from "@/data/school-variants";
import { matchesCanonicalSchoolManifest } from "./canonical-manifest";
const expectedPanels:Record<string,readonly [number,number]>={"wing-left":[675,2025],top:[248,3300],bottom:[540,3300],"wing-right":[675,2025]};
const pngMagic=Buffer.from([137,80,78,71,13,10,26,10]);

async function realPng(ref:StoredImageRef,w:number,h:number){
 const a=await getArtifact(ref.sha256);
 if(!a||a.mime!=="image/png"||ref.mime!=="image/png"||a.bytes.length<33||a.bytes.length>28*1024*1024||sha256Of(a.bytes)!==ref.sha256)return false;
 if(!a.bytes.subarray(0,8).equals(pngMagic)||a.bytes.toString("ascii",12,16)!=="IHDR"||a.bytes.readUInt32BE(16)!==w||a.bytes.readUInt32BE(20)!==h)return false;
 // Dimensions are bounded BEFORE native decode. Genuine complete PNG and exact print geometry, not a forged header.
 try{const image=await loadImage(a.bytes);return image.width===w&&image.height===h;}catch{return false;}
}
export async function validPurchaseProof(rev:RevisionRecord):Promise<boolean>{
 if(rev.variant!==SCHOOL_SHIPPING_VARIANT||!rev.approval||!rev.parts||rev.panels.length!==4)return false;
 const manifest=rev.parts as Record<string,unknown>,rows=manifest.rows,bars=manifest.bars,qr=manifest.qr as Record<string,unknown>|null;
 const nonempty=(v:unknown)=>typeof v==="string"&&v.trim().length>0;
 const boundedPositive=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<=50;
 if(typeof manifest.designName!=="string"||typeof manifest.plateState!=="string"||typeof manifest.tileSizeInches!=="number"||!Number.isFinite(manifest.tileSizeInches)||manifest.tileSizeInches<=0||!qr||typeof qr.enabled!=="boolean"||typeof qr.url!=="string"||!Array.isArray(bars)||bars.length>50)return false;
 if(!Array.isArray(rows)||!rows.length||rows.length>500||rows.some(v=>!v||typeof v!=="object"||!nonempty(v.pieceId)||!nonempty(v.sku)||!nonempty(v.name)||typeof v.color!=="string"||!nonempty(v.size)||typeof v.dieCut!=="boolean"||!boundedPositive(v.qty)||!v.span||!boundedPositive(v.span.cols)||!boundedPositive(v.span.rows)))return false;
 if(bars.some(v=>!v||typeof v!=="object"||typeof v.text!=="string"||typeof v.fontFamily!=="string"||typeof v.row!=="string"||!boundedPositive(v.widthUnits)||typeof v.widthIn!=="string"||typeof v.heightIn!=="string"||typeof v.qr!=="boolean"))return false;
 if(!Number.isSafeInteger(manifest.totalTiles)||!Number.isSafeInteger(manifest.totalCells)||Number(manifest.totalTiles)!==rows.reduce((n,v)=>n+v.qty,0)||Number(manifest.totalCells)!==rows.reduce((n,v)=>n+v.qty*v.span.cols*v.span.rows,0))return false;
 if(!matchesCanonicalSchoolManifest(rev.design,rev.school,rev.parts))return false;
 if(!await realPng(rev.proof,2025,4650))return false;
 const found=new Set<string>();
 for(const p of rev.panels){
   const name=Object.keys(expectedPanels).find(k=>p.name.toLowerCase().endsWith("-"+k)||p.name.toLowerCase()===k);
   if(!name||found.has(name))return false;
   found.add(name);const [w,h]=expectedPanels[name];
   if(!await realPng(p,w,h))return false;
 }
 return found.size===4;
}