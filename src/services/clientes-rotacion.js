'use strict';
function dias(valor){if(valor==null||String(valor).trim()==='')return null;const n=Number(String(valor).trim());if(![7,14].includes(n))throw Error('Rotación inválida: '+valor+'. Usá 7 o 14 días.');return n;}
function inicio(valor){const s=String(valor||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)throw Error('Indicá una fecha válida de inicio de rotación.');return s;}
function sql(alias,fecha){return `(nullif(to_jsonb(${alias})->>'rotacion_inicio','') IS NULL OR ((${fecha})::date>=((to_jsonb(${alias})->>'rotacion_inicio')::date) AND (coalesce((to_jsonb(${alias})->>'rotacion_dias')::integer,7)=7 OR mod((((${fecha})::date-((to_jsonb(${alias})->>'rotacion_inicio')::date))/7),2)=0)))`;}
async function preparar(db){await db.query('ALTER TABLE clientes_asignaciones ADD COLUMN IF NOT EXISTS rotacion_dias integer CHECK(rotacion_dias IN (7,14)), ADD COLUMN IF NOT EXISTS rotacion_inicio date');}
function corresponde(fecha,desde,rotacion){const d=(Date.parse(fecha+'T00:00:00Z')-Date.parse(desde+'T00:00:00Z'))/86400000;return d>=0&&(rotacion===7||Math.floor(d/7)%2===0);}
module.exports={dias,inicio,sql,preparar,corresponde};
