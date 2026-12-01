const express = require("express");
const db = require("../config/database");

const router = express.Router();
router.use(async(req,res,next)=>{const e=req.secEmpresaPublica;if(!e||e.codigo.toLowerCase()==='rebesa')return next();try{await db.query('CREATE TABLE IF NOT EXISTS public.configuracion_empresa_sec(empresa_id uuid PRIMARY KEY REFERENCES public.empresas(id),nombre_empresa text NOT NULL,logo_base64 text,color_principal text,updated_at timestamptz NOT NULL DEFAULT now())');if(req.method==='GET'){const r=await db.query('SELECT nombre_empresa,logo_base64,color_principal,updated_at FROM public.configuracion_empresa_sec WHERE empresa_id=$1',[e.id]);return res.json(r.rows[0]||{id:1,nombre_empresa:e.nombre,logo_base64:null,color_principal:'#071b3a'});}if(req.method==='PUT'){const b=req.body||{},r=await db.query('INSERT INTO public.configuracion_empresa_sec(empresa_id,nombre_empresa,logo_base64,color_principal) VALUES($1,$2,$3,$4) ON CONFLICT(empresa_id) DO UPDATE SET nombre_empresa=coalesce($2,configuracion_empresa_sec.nombre_empresa),logo_base64=coalesce($3,configuracion_empresa_sec.logo_base64),color_principal=coalesce($4,configuracion_empresa_sec.color_principal),updated_at=now() RETURNING *',[e.id,b.nombre_empresa||e.nombre,b.logo_base64||null,b.color_principal||null]);return res.json({mensaje:'Configuración actualizada',configuracion:r.rows[0]});}return res.status(405).json({error:'Operación no disponible'});}catch(err){next(err);}});

router.get("/", async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        id,
        nombre_empresa,
        logo_base64,
        color_principal,
        updated_at
      FROM configuracion_sistema
      WHERE id = 1
    `);

    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({
      error: "Error al obtener configuración",
      detalle: error.message
    });
  }
});

router.put("/", async (req, res) => {
  try {
    const {
      nombre_empresa,
      logo_base64,
      color_principal
    } = req.body;

    const result = await db.query(
      `
      UPDATE configuracion_sistema
      SET
        nombre_empresa = COALESCE($1, nombre_empresa),
        logo_base64 = COALESCE($2, logo_base64),
        color_principal = COALESCE($3, color_principal),
        updated_at = NOW()
      WHERE id = 1
      RETURNING *
      `,
      [
        nombre_empresa || null,
        logo_base64 || null,
        color_principal || null
      ]
    );

    res.json({
      mensaje: "Configuración actualizada",
      configuracion: result.rows[0]
    });

  } catch (error) {
    res.status(500).json({
      error: "Error al actualizar configuración",
      detalle: error.message
    });
  }
});

module.exports = router;