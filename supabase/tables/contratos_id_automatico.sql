-- Contratos: ID automático y reparación del contrato 4 (03/12/2026).
--
-- Qué pasó: el alta de un contrato dejaba teclear el ID y guardaba con upsert, así que al
-- escribir 4 (ya ocupado por «Conserjes Arenas 2012», con 22 facturas de 2014-2016) se
-- SOBRESCRIBIÓ ese contrato con los datos de «Salvamento Teatinos» en vez de dar error.
--
-- 1) Secuencia propia para contratos.id (default nextval), siempre por delante del máximo.
-- 2) El contrato nuevo se mueve a un ID nuevo con todo lo que se le creó (presupuestos,
--    tarifas, personal, instalaciones, actividades, registros, preparación de facturación).
-- 3) El 4 recupera sus datos originales (tomados del proyecto antiguo, public.contratos).

create sequence if not exists coordinacion.contratos_id_seq owned by coordinacion.contratos.id;

select setval('coordinacion.contratos_id_seq', (select max(id) from coordinacion.contratos));

alter table coordinacion.contratos
  alter column id set default nextval('coordinacion.contratos_id_seq');

grant usage, select on sequence coordinacion.contratos_id_seq to authenticated;

do $$
declare
  v_nuevo integer := nextval('coordinacion.contratos_id_seq');
begin
  if not exists (select 1 from coordinacion.contratos where id = 4 and contrato = 'Salvamento Teatinos') then
    raise notice 'El contrato 4 ya no es Salvamento Teatinos: no se toca nada.';
    return;
  end if;

  insert into coordinacion.contratos
  select (jsonb_populate_record(null::coordinacion.contratos,
            to_jsonb(c) || jsonb_build_object('id', v_nuevo))).*
  from coordinacion.contratos c where c.id = 4;

  update coordinacion.contratos_presupuestos           set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.contratos_funciones              set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.contrato_personal                set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.contrato_instalaciones           set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.actividades                      set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.registros                        set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.contratos_facturacion_lineas     set contrato_id = v_nuevo where contrato_id = 4;
  update coordinacion.contratos_facturacion_preparaciones set contrato_id = v_nuevo where contrato_id = 4;

  update coordinacion.contratos set
    contrato = 'Conserjes Arenas 2012',
    descripcion = 'INFORMACIÓN, ATENCIÓN AL PÚBLICO Y APOYO OPERATIVO DE LAS INSTALACIONES DEPORTIVAS "CORREDORIA ARENA" Y "FLORIDA ARENA"',
    presupuesto_anual = 0,
    fecha_inicio = '2012-08-15',
    fecha_fin = '2016-08-14',
    expediente = 'CC12/033',
    cpv = null,
    importe = null,
    cliente = 'Ayuntamiento de Oviedo',
    activo = false,
    seleccionar = false,
    desplazamiento = true,
    agrupacion_nomina = null,
    iva = 0.21,
    tiene_nocturnidad = false,
    nocturnidad_inicio = '22:00',
    nocturnidad_fin = '06:00'
  where id = 4;
end $$;
