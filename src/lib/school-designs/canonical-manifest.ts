import { isDeepStrictEqual } from "node:util";
import { SCHOOL_SHIPPING_VARIANT, SCHOOL_VARIANTS } from "@/data/school-variants";
import { getPiece, getSet } from "@/data/sets";
import { buildGrid } from "@/lib/utils/slot-generator";
import { canPlace, placementContext, tileSpan, visibleAnchorSlots, UPLOAD_PIECE_ID, UPLOAD_SET_ID } from "@/lib/utils/snappet";
import { buildPanelPartsList, type PartsList } from "@/lib/order/parts-list";
import type { FrameConfig,PlacedTile,PlacedTextBar,QRCodeConfig,SectionId,SectionState } from "@/lib/types";
import { coercePartsList } from "./submission";

function object(v:unknown):Record<string,unknown>|null{return v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;}
function text(v:unknown,max:number):v is string{return typeof v==="string"&&v.length<=max;}
function int(v:unknown,min:number,max:number):v is number{return typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;}
const sectionIds=new Set(["wing-left","wing-right","top","bottom"]);
const schoolPieces=new Set(getSet("school")?.pieces.map(p=>p.id)??[]);

/** Derive the printable manifest using the same shared builder library and the server's shipping geometry,
 * never the browser's claimed SKU or arbitrary frame dimensions. Reject invalid anchors, pieces,
 * section/text-bar shapes, off-grid/non-square/overlapping produced badges. This does not re-render
 * the art pixels; the approved immutable overview/panel binaries are checked separately. */
export function canonicalSchoolManifest(rawDesign:unknown,school:string|null):PartsList|null{
 const d=object(rawDesign);
 if(!d||!school||!text(d.designName,200)||!text(d.plateState,40)||typeof d.dieCut!=="boolean")return null;
 const config:FrameConfig=SCHOOL_VARIANTS[SCHOOL_SHIPPING_VARIANT].config;
 if(!isDeepStrictEqual(d.frameConfig,config))return null;
 const slotObj=object(d.slots),sectionsObj=object(d.sections),qr=object(d.qrCode);
 if(!slotObj||!sectionsObj||!qr||typeof qr.enabled!=="boolean"||!text(qr.url,500)||typeof qr.size!=="number"||!Number.isFinite(qr.size)||qr.size<0||qr.size>1000||!Array.isArray(d.textBars)||d.textBars.length>50)return null;
 const grid=buildGrid(config);
 if(Object.keys(slotObj).length>grid.slots.length||Object.keys(sectionsObj).length>4)return null;
 for(const [id,value] of Object.entries(slotObj)){
  const v=object(value);if(!grid.coordOf(id)||!v||!text(v.pieceId,120)||!text(v.setId,80))return null;
  const span=v.span===undefined?{cols:1,rows:1}:object(v.span);
  if(!span||!int(span.cols,1,config.topSlots)||!int(span.rows,1,config.leftSlots+2))return null;
  if(v.pieceId===UPLOAD_PIECE_ID){
    const art=object(v.image);
    if(v.setId!==UPLOAD_SET_ID||!art||!text(art.url,4000000)||!art.url.startsWith("data:image/"))return null;
  }else{
    const piece=getPiece(v.pieceId);
    if(!piece||(!schoolPieces.has(v.pieceId)&&!v.pieceId.startsWith("mark:"+school+":")))return null;
  }
 }
 for(const [id,value] of Object.entries(sectionsObj)){
  const s=object(value);
  if(!sectionIds.has(id)||!s||!["tiles","text","image"].includes(String(s.mode)))return null;
  if(s.mode==="text"){
   const b=object(s.text);if(!b||!text(b.text,200)||!text(b.fontFamily,200)||!text(b.backgroundColor,40))return null;
  }
  if(s.mode==="image"&&!text(s.imageUrl,4000000))return null;
 }
 for(const value of d.textBars){
  const b=object(value),cfg=object(b?.config);
  if(!b||!cfg||!["top","bottom"].includes(String(b.row))||!int(b.startIndex,0,config.topSlots-1)||!int(b.widthUnits,1,config.topSlots)||b.startIndex+b.widthUnits>config.topSlots||typeof b.qr!=="boolean"||!text(cfg.text,200)||!text(cfg.fontFamily,200))return null;
 }
 const slots=slotObj as unknown as Record<string,PlacedTile>,sections=sectionsObj as Partial<Record<SectionId,SectionState>>,textBars=d.textBars as PlacedTextBar[];
 const visible=visibleAnchorSlots(slots,grid,sections);
 const ctx=placementContext(config,{slots:visible,sections,textBars},grid);
 for(const [id,tile] of Object.entries(visible)){
  const coord=grid.coordOf(id);if(!coord)return null;
  const result=canPlace(ctx,coord,tileSpan(tile),id);
  if(!result.ok||result.evicts.length>0)return null;
 }
 try{
  const derived=buildPanelPartsList({slots,textBars,sections,qrCode:qr as unknown as QRCodeConfig,plateState:d.plateState,designName:d.designName,tileSizeInches:config.tileSizeInches,dieCut:d.dieCut,frameConfig:config});
  return coercePartsList(derived);
 }catch{return null;}
}
/** Compare canonical fields, without relying on locale-sensitive render ordering of rows. */
export function matchesCanonicalSchoolManifest(rawDesign:unknown,school:string|null,storedParts:unknown):boolean{
 const expected=canonicalSchoolManifest(rawDesign,school);
 const actual=coercePartsList(storedParts);
 if(!expected||!actual)return false;
 const ordered=(p:PartsList)=>({...p,rows:[...p.rows].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),"en"))});
 return isDeepStrictEqual(ordered(expected),ordered(actual));
}