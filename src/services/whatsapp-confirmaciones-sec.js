'use strict';
const crypto=require('node:crypto');const ready=new WeakMap();
function firma(body,header,secret){if(!secret||!Buffer.isBuffer(body)||!/^sha256=[a-f0-9]{64}$/.test(header||''))return false;const a=crypto.createHmac('sha256',secret).update(body).digest(),b=Buffer.from(header.slice(7),'hex');return a.length===b.length&&crypto.timingSafeEqual(a,b);}
async function preparar(db){if(!ready.has(db))ready.set(db,db.query(`CREATE TABLE IF NOT EXISTS distribucion.whatsapp_confirmaciones(empresa_id uuid NOT NULL REFERENCES distribucion.empresas(id),mensaje_id text NOT NULL,enviado_en timestamptz,entregado_en timestamptz,leido_en timestamptz,fallido_en timestamptz,codigo_error integer,actualizado_en timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(empresa_id,mensaje_id));CREATE TABLE IF NOT EXISTS distribucion.whatsapp_webhook_control(empresa_id uuid PRIMARY KEY REFERENCES distribucion.empresas(id),verificado_en timestamptz,ultimo_evento_en timestamptz)` ).catch(e=>{ready.delete(db);throw e;}));await ready.get(db);}
function eventos(body,env,ahora=Date.now()){
 const out=[];if(body?.object!=='whatsapp_business_account')return out;
 for(const entry of body.entry||[]){if(String(entry.id)!==(env.WHATSAPP_WABA_ID||'4451712535077493'))continue;
  for(const change of entry.changes||[]){const v=change.value;if(change.field!=='messages'||v?.messaging_product!=='whatsapp')continue;
   for(const s of v.statuses||[]){const fecha=Number(s.timestamp)*1000;if(!['sent','delivered','read','failed'].includes(s.status)||typeof s.id!=='string'||s.id.length>600||!s.id.startsWith('wamid.')||!Number.isFinite(fecha)||fecha>ahora+300000||fecha<ahora-60*86400000)continue;out.push({id:s.id,estado:s.status,fecha:new Date(fecha).toISOString(),error:Number.isInteger(s.errors?.[0]?.code)?s.errors[0].code:null});if(out.length>=1000)return out;}
  }
 }return out;
}
async function conectarCuenta(db,env=process.env,meta=require('./whatsapp-meta-sec').crear(env)){
 if(env.WHATSAPP_WEBHOOK_LIVE!=='true'||!env.WHATSAPP_APP_SECRET||!env.WHATSAPP_ACCESS_TOKEN)return;
 await preparar(db);await db.query('ALTER TABLE distribucion.whatsapp_webhook_control ADD COLUMN IF NOT EXISTS suscrito_en timestamptz,ADD COLUMN IF NOT EXISTS conexion_error text,ADD COLUMN IF NOT EXISTS ultimo_webhook_en timestamptz');
 const empresa=await db.query('SELECT id FROM distribucion.empresas WHERE id=$1::uuid AND activo',[env.WHATSAPP_EMPRESA_ID||null]);if(empresa.rowCount!==1)return;const id=empresa.rows[0].id;
 try{const path=(env.WHATSAPP_WABA_ID||'4451712535077493')+'/subscribed_apps',app=env.WHATSAPP_APP_ID||'4182892251841641';const tiene=d=>d.data?.some(x=>String(x.whatsapp_business_api_data?.id||x.id)===app);let d=await meta.graph(path);if(!tiene(d)){await meta.graph(path,'POST',{});d=await meta.graph(path);}if(!tiene(d))throw Error('Meta no confirmó la suscripción de esta aplicación.');await db.query('INSERT INTO distribucion.whatsapp_webhook_control(empresa_id,suscrito_en) VALUES($1,now()) ON CONFLICT(empresa_id) DO UPDATE SET suscrito_en=coalesce(distribucion.whatsapp_webhook_control.suscrito_en,now()),conexion_error=NULL',[id]);}
 catch(e){await db.query('INSERT INTO distribucion.whatsapp_webhook_control(empresa_id,conexion_error) VALUES($1,$2) ON CONFLICT(empresa_id) DO UPDATE SET conexion_error=excluded.conexion_error',[id,String(e.message).slice(0,250)]);}
}
module.exports={firma,preparar,eventos,conectarCuenta};
