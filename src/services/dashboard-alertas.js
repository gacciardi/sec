'use strict';
// Misma clasificación de alertas; comparte la lectura con el dashboard.
function alertasOperativas(rows){
 const result={rows};
    const ahora = new Date();
    const alertas = [];

    result.rows.forEach(r => {
      const vendedor = `${r.vendedor} - Legajo ${r.legajo || ""}`;
      const programados = Number(r.programados || 0);
      const visitados = Number(r.visitados || 0);
      const cobertura = programados > 0
        ? (visitados / programados) * 100
        : 0;

      if (!r.ultimo_gps) {
        alertas.push({
          tipo: "SIN_GPS",
          prioridad: "ALTA",
          descripcion: `${vendedor} no reportó GPS hoy`
        });
      } else {
        const minGps = Math.floor((ahora - new Date(r.ultimo_gps)) / 60000);

        if (minGps > 15) {
          alertas.push({
            tipo: "GPS_DEMORADO",
            prioridad: "ALTA",
            descripcion: `${vendedor} no reporta GPS hace ${minGps} minutos`
          });
        }
      }

      if (r.hora_llegada) {
        const minCliente = Math.floor((ahora - new Date(r.hora_llegada)) / 60000);

        if (minCliente > 60) {
          alertas.push({
            tipo: "MUCHO_TIEMPO_CLIENTE",
            prioridad: "MEDIA",
            descripcion: `${vendedor} lleva ${minCliente} minutos en ${r.cliente_actual}`
          });
        }
      }

      if (programados > 0 && visitados === 0) {
        alertas.push({
          tipo: "SIN_VISITAS",
          prioridad: "MEDIA",
          descripcion: `${vendedor} todavía no registró visitas`
        });
      }

      if (ahora.getHours() >= 14 && programados > 0 && cobertura < 30) {
        alertas.push({
          tipo: "BAJA_COBERTURA",
          prioridad: "ALTA",
          descripcion: `${vendedor} tiene cobertura baja: ${cobertura.toFixed(1)}%`
        });
      }
    });

    return alertas;
}
module.exports=alertasOperativas;
