-- Módulo de fichajes, fase 1: datos y permisos.
-- Esquema coordinacion. Diseño: edp-portal-laboral/docs/fusion-coordinacion/fichajes.md
--
-- Los fichajes viven en registros_horarios (origen = 'fichaje'), junto a las filas
-- importadas. El personal nunca toca la tabla: todo pasa por las funciones
-- fichaje_*, y un disparador rechaza cualquier otra escritura sobre un fichaje.

-- 1 · Columnas -----------------------------------------------------------------
alter table coordinacion.registros_horarios
  add column if not exists personal_id integer,
  add column if not exists contrato_id integer,
  add column if not exists puesto_id integer,
  add column if not exists actividad_id bigint,
  add column if not exists registro_id bigint,
  add column if not exists origen text not null default 'importado'
    check (origen in ('importado', 'fichaje')),
  add column if not exists estado text not null default 'fichaje'
    check (estado in ('prevision', 'fichaje')),
  add column if not exists fichado_en timestamptz,
  add column if not exists fichado_por uuid,
  add column if not exists editado boolean not null default false,
  add column if not exists editado_en timestamptz,
  add column if not exists editado_por uuid,
  add column if not exists motivo_edicion text;

create index if not exists registros_horarios_personal_fecha_idx
  on coordinacion.registros_horarios (personal_id, fecha) where origen = 'fichaje';

create unique index if not exists registros_horarios_fichaje_unico
  on coordinacion.registros_horarios (personal_id, fecha, hora_inicio)
  where origen = 'fichaje' and not eliminado;

-- 2 · Identificador automático ---------------------------------------------------
create sequence if not exists coordinacion.registros_horarios_id_seq
  owned by coordinacion.registros_horarios.id;
select setval('coordinacion.registros_horarios_id_seq',
  greatest((select coalesce(max(id), 0) from coordinacion.registros_horarios), 1));
alter table coordinacion.registros_horarios
  alter column id set default nextval('coordinacion.registros_horarios_id_seq');
grant usage on sequence coordinacion.registros_horarios_id_seq to authenticated, service_role;
revoke truncate on coordinacion.registros_horarios from anon, authenticated;

-- 3 · Historial de cambios -------------------------------------------------------
create table if not exists coordinacion.registros_horarios_cambios (
  id bigint generated always as identity primary key,
  registro_horario_id integer not null,
  contrato_id integer,
  accion text not null,
  antes jsonb,
  despues jsonb,
  usuario uuid,
  creado_en timestamptz not null default now()
);
create index if not exists registros_horarios_cambios_registro_idx
  on coordinacion.registros_horarios_cambios (registro_horario_id);
alter table coordinacion.registros_horarios_cambios enable row level security;
revoke all on coordinacion.registros_horarios_cambios from anon, authenticated;
grant select on coordinacion.registros_horarios_cambios to authenticated;
drop policy if exists registros_horarios_cambios_lectura on coordinacion.registros_horarios_cambios;
create policy registros_horarios_cambios_lectura on coordinacion.registros_horarios_cambios
  for select to authenticated
  using (
    coordinacion.is_coordinacion_admin()
    or contrato_id in (select coordinacion.coordinacion_manageable_contrato_ids())
  );

-- 4 · Protección -----------------------------------------------------------------
create or replace function coordinacion.fichaje_proteger()
returns trigger
language plpgsql
security definer
set search_path = coordinacion, extensions
as $$
declare
  v_desde_funcion boolean := coalesce(current_setting('coordinacion.fichaje_rpc', true), '') = 'on';
  -- Sin usuario = migraciones y guiones con la clave de servicio.
  v_libre boolean := auth.uid() is null;
begin
  if tg_op = 'INSERT' then
    -- La pantalla antigua calcula max(id)+1: nunca puede caer sobre un fichaje.
    if new.id is null or exists (
      select 1 from coordinacion.registros_horarios r where r.id = new.id and r.origen = 'fichaje'
    ) then
      new.id := nextval('coordinacion.registros_horarios_id_seq');
    elsif new.id > (select last_value from coordinacion.registros_horarios_id_seq) then
      perform setval('coordinacion.registros_horarios_id_seq', new.id);
    end if;
    if new.origen = 'fichaje' and not (v_libre or v_desde_funcion) then
      raise exception 'Los fichajes solo se crean desde Fichajes.' using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if (old.origen = 'fichaje' or new.origen = 'fichaje') and not (v_libre or v_desde_funcion) then
      raise exception 'Los fichajes solo se cambian desde Fichajes.' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.origen = 'fichaje' and not v_libre then
    raise exception 'Los fichajes no se borran de la tabla.' using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists trg_fichaje_proteger on coordinacion.registros_horarios;
create trigger trg_fichaje_proteger
  before insert or update or delete on coordinacion.registros_horarios
  for each row execute function coordinacion.fichaje_proteger();

create or replace function coordinacion.fichaje_historial()
returns trigger
language plpgsql
security definer
set search_path = coordinacion, extensions
as $$
declare
  v_fila coordinacion.registros_horarios;
begin
  if tg_op = 'DELETE' then v_fila := old; else v_fila := new; end if;
  if v_fila.origen = 'fichaje' then
    insert into coordinacion.registros_horarios_cambios
      (registro_horario_id, contrato_id, accion, antes, despues, usuario)
    values (
      v_fila.id, v_fila.contrato_id, lower(tg_op),
      case when tg_op <> 'INSERT' then to_jsonb(old) end,
      case when tg_op <> 'DELETE' then to_jsonb(new) end,
      auth.uid()
    );
  end if;
  return null;
end;
$$;

drop trigger if exists trg_fichaje_historial on coordinacion.registros_horarios;
create trigger trg_fichaje_historial
  after insert or update or delete on coordinacion.registros_horarios
  for each row execute function coordinacion.fichaje_historial();

-- 5 · Funciones internas ---------------------------------------------------------
create or replace function coordinacion.fichaje_hoy()
returns date language sql stable
as $$ select (now() at time zone 'Europe/Madrid')::date $$;

-- Un mes se cierra para el trabajador al empezar el día 3 del mes siguiente.
create or replace function coordinacion.fichaje_mes_cerrado(p_fecha date)
returns boolean language sql stable
set search_path = coordinacion
as $$
  select coordinacion.fichaje_hoy() >= (date_trunc('month', p_fecha) + interval '1 month 2 days')::date
$$;

-- Ficha de personal de quien ha iniciado sesión (cuenta del portal).
create or replace function coordinacion.fichaje_mi_persona()
returns integer
language sql stable security definer
set search_path = coordinacion, extensions
as $$
  select e.coordinacion_personal_id::integer
  from public.personal p
  join public.coordinacion_personal_equivalencias e on e.portal_personal_id = p.id
  where p.auth_user_id = auth.uid()
    and e.estado <> 'descartado'
    and e.coordinacion_personal_id is not null
  order by (e.estado = 'confirmado') desc, e.coordinacion_personal_id
  limit 1
$$;

-- Contrato + instalación en los que la persona puede fichar ese día.
create or replace function coordinacion.fichaje_instalaciones(p_persona integer, p_fecha date)
returns table (contrato_id integer, instalacion_id integer)
language sql stable security definer
set search_path = coordinacion, extensions
as $$
  select distinct cp.contrato_id, ci.instalacion_id
  from coordinacion.contrato_personal cp
  join coordinacion.contrato_instalaciones ci on ci.contrato_id = cp.contrato_id
  where cp.personal_id = p_persona
    and cp.activo and cp.removed_at is null
    and coalesce(cp.fecha_inicio, p_fecha) <= p_fecha and coalesce(cp.fecha_fin, p_fecha) >= p_fecha
    and ci.activo and ci.removed_at is null
    and coalesce(ci.fecha_inicio, p_fecha) <= p_fecha and coalesce(ci.fecha_fin, p_fecha) >= p_fecha
$$;

-- Puestos de la vida laboral vigente ese día.
create or replace function coordinacion.fichaje_puestos(p_persona integer, p_fecha date)
returns table (puesto_id integer)
language sql stable security definer
set search_path = coordinacion, extensions
as $$
  select distinct h.puesto_id
  from coordinacion.historiales_laborales h
  where h.personal_id = p_persona and h.puesto_id is not null
    and h.fecha_alta <= p_fecha and coalesce(h.fecha_baja, p_fecha) >= p_fecha
$$;

-- Horario del día: los registros mandan sobre las actividades, contrato a contrato.
create or replace function coordinacion.fichaje_horario(p_persona integer, p_fecha date)
returns table (
  origen text, id bigint, contrato_id integer, instalacion_id integer, puesto_id integer,
  hora_inicio time, hora_fin time, tipo_jornada text
)
language sql stable security definer
set search_path = coordinacion, extensions
as $$
  with regs as (
    select r.* from coordinacion.registros r
    where r.personal_id = p_persona and r.fecha = p_fecha
  )
  select 'registro', r.id, r.contrato_id, r.instalacion_id, r.puesto_id, r.hora_inicio, r.hora_fin,
    case s.situacion
      when 'VAC' then 'Vacaciones' when 'FEST' then 'Festivo'
      when 'NORM' then 'Normal' when 'SUST' then 'Normal' else 'Otro'
    end
  from regs r
  left join coordinacion.situaciones s on s.id = r.situacion_id
  -- CAMB y LG: la persona no hace ese turno.
  where coalesce(s.situacion, 'NORM') not in ('CAMB', 'LG')
    and r.hora_inicio is not null and r.hora_fin is not null
  union all
  select 'actividad', a.id, a.contrato_id, a.instalacion_id, a.puesto_id, h.inicio, h.fin, 'Normal'
  from coordinacion.actividades a
  cross join lateral (
    select
      coalesce(nullif(a.horarios_personalizados -> extract(isodow from p_fecha)::int::text ->> 'hora_inicio', '')::time, a.hora_inicio) as inicio,
      coalesce(nullif(a.horarios_personalizados -> extract(isodow from p_fecha)::int::text ->> 'hora_fin', '')::time, a.hora_fin) as fin
  ) h
  where a.personal_id = p_persona and a.activo
    and p_fecha between a.fecha_inicio and a.fecha_fin
    and extract(isodow from p_fecha)::int = any (a.dias_semana)
    and h.inicio is not null and h.fin is not null
    and not exists (select 1 from regs r where r.contrato_id is not distinct from a.contrato_id)
$$;

-- 6 · Funciones que usa la pantalla ----------------------------------------------
create or replace function coordinacion.fichaje_mi_dia(p_fecha date)
returns jsonb
language plpgsql stable security definer
set search_path = coordinacion, extensions
as $$
declare
  v_yo integer := coordinacion.fichaje_mi_persona();
begin
  if v_yo is null then
    raise exception 'Tu cuenta no está enlazada con una ficha de personal.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'fecha', p_fecha,
    'cerrado', coordinacion.fichaje_mes_cerrado(p_fecha),
    'horario', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.hora_inicio)
      from (
        select h.*, i.instalacion, pu.puesto,
          (select f.id from coordinacion.registros_horarios f
            where f.origen = 'fichaje' and not f.eliminado and f.personal_id = v_yo and f.fecha = p_fecha
              and ((h.origen = 'registro' and f.registro_id = h.id)
                or (h.origen = 'actividad' and f.actividad_id = h.id)
                or f.hora_inicio = h.hora_inicio)
            limit 1) as fichaje_id
        from coordinacion.fichaje_horario(v_yo, p_fecha) h
        left join coordinacion.instalaciones i on i.id = h.instalacion_id
        left join coordinacion.puestos pu on pu.id = h.puesto_id
      ) x), '[]'::jsonb),
    'fichajes', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.hora_inicio)
      from (
        select f.id, f.fecha, f.hora_inicio, f.hora_fin, f.instalacion_id, f.centro, f.puesto_id, f.puesto,
          f.tipo_jornada, f.observacion, f.estado, f.editado, f.motivo_edicion, f.fichado_en
        from coordinacion.registros_horarios f
        where f.origen = 'fichaje' and not f.eliminado and f.personal_id = v_yo and f.fecha = p_fecha
      ) x), '[]'::jsonb)
  );
end;
$$;

-- Mes completo: días con horario y filas propias (fichajes e importadas).
create or replace function coordinacion.fichaje_mi_mes(p_mes date)
returns jsonb
language plpgsql stable security definer
set search_path = coordinacion, extensions
as $$
declare
  v_yo integer := coordinacion.fichaje_mi_persona();
  v_ini date := date_trunc('month', p_mes)::date;
  v_fin date := (date_trunc('month', p_mes) + interval '1 month - 1 day')::date;
  v_dni text;
begin
  if v_yo is null then
    raise exception 'Tu cuenta no está enlazada con una ficha de personal.' using errcode = '42501';
  end if;
  select nullif(btrim(p.dni), '') into v_dni from coordinacion.personal p where p.id = v_yo;
  return jsonb_build_object(
    'cerrado', coordinacion.fichaje_mes_cerrado(v_ini),
    'dias_con_horario', coalesce((
      select jsonb_agg(d::date order by d)
      from generate_series(v_ini, v_fin, interval '1 day') d
      where exists (select 1 from coordinacion.fichaje_horario(v_yo, d::date))
    ), '[]'::jsonb),
    'filas', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.fecha, x.hora_inicio)
      from (
        select f.id, f.fecha, f.hora_inicio, f.hora_fin, f.centro, f.puesto, f.tipo_jornada,
          f.observacion, f.origen, f.estado, f.editado, f.fichado_en
        from coordinacion.registros_horarios f
        where not f.eliminado and f.fecha between v_ini and v_fin
          and ((f.origen = 'fichaje' and f.personal_id = v_yo)
            or (f.origen = 'importado' and f.dni = v_dni))
      ) x), '[]'::jsonb)
  );
end;
$$;

-- Instalaciones y puestos para el alta manual.
create or replace function coordinacion.fichaje_mis_opciones(p_fecha date)
returns jsonb
language plpgsql stable security definer
set search_path = coordinacion, extensions
as $$
declare
  v_yo integer := coordinacion.fichaje_mi_persona();
begin
  if v_yo is null then
    raise exception 'Tu cuenta no está enlazada con una ficha de personal.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'instalaciones', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.instalacion, x.contrato)
      from (
        select o.contrato_id, c.contrato, o.instalacion_id, i.instalacion
        from coordinacion.fichaje_instalaciones(v_yo, p_fecha) o
        join coordinacion.instalaciones i on i.id = o.instalacion_id
        join coordinacion.contratos c on c.id = o.contrato_id
      ) x), '[]'::jsonb),
    'puestos', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.puesto)
      from (
        select pu.id as puesto_id, pu.puesto
        from coordinacion.fichaje_puestos(v_yo, p_fecha) o
        join coordinacion.puestos pu on pu.id = o.puesto_id
      ) x), '[]'::jsonb)
  );
end;
$$;

-- Crear, confirmar una previsión o cambiar un fichaje.
--   p_id nulo      -> alta propia: desde un registro, una actividad o a mano.
--   p_id informado -> cambio de horas, tipo o comentario (propio, o de coordinación).
create or replace function coordinacion.fichaje_guardar(
  p_fecha date,
  p_hora_inicio time,
  p_hora_fin time,
  p_tipo_jornada text,
  p_observacion text default null,
  p_registro_id bigint default null,
  p_actividad_id bigint default null,
  p_instalacion_id integer default null,
  p_puesto_id integer default null,
  p_contrato_id integer default null,
  p_id integer default null,
  p_motivo text default null
)
returns integer
language plpgsql security definer
set search_path = coordinacion, extensions
as $$
declare
  v_yo integer := coordinacion.fichaje_mi_persona();
  v_hoy date := coordinacion.fichaje_hoy();
  v_obs text := nullif(btrim(coalesce(p_observacion, '')), '');
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_antes coordinacion.registros_horarios;
  v_propio boolean;
  v_gestor boolean;
  v_cambia boolean;
  v_contrato integer;
  v_instalacion integer;
  v_puesto integer;
  v_actividad bigint;
  v_contratos integer[];
  v_nombre text;
  v_dni text;
  v_id integer;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para fichar.' using errcode = '42501';
  end if;
  if p_hora_inicio is null or p_hora_fin is null or p_hora_inicio = p_hora_fin then
    raise exception 'Indica la hora de inicio y la de fin.' using errcode = '22023';
  end if;
  if p_tipo_jornada is null or p_tipo_jornada not in ('Normal', 'Vacaciones', 'Festivo', 'Otro') then
    raise exception 'Elige el tipo de jornada.' using errcode = '22023';
  end if;
  if p_tipo_jornada = 'Otro' and v_obs is null then
    raise exception 'Con «Otro» el comentario es obligatorio.' using errcode = '22023';
  end if;

  if p_id is not null then
    select * into v_antes from coordinacion.registros_horarios where id = p_id for update;
    if not found or v_antes.origen <> 'fichaje' or v_antes.eliminado then
      raise exception 'El fichaje no existe.' using errcode = 'P0002';
    end if;
    v_propio := coalesce(v_antes.personal_id = v_yo, false);
    v_gestor := coalesce(coordinacion.can_manage_coordinacion_contrato(v_antes.contrato_id), false);
    if not (v_propio or v_gestor) then
      raise exception 'No tienes acceso a este fichaje.' using errcode = '42501';
    end if;
    if not v_gestor and coordinacion.fichaje_mes_cerrado(v_antes.fecha) then
      raise exception 'El mes está cerrado: ya solo se puede consultar.' using errcode = '42501';
    end if;
    if p_fecha is distinct from v_antes.fecha then
      raise exception 'La fecha no se cambia: borra el fichaje y crea otro.' using errcode = '22023';
    end if;

    v_cambia := (p_hora_inicio, p_hora_fin, p_tipo_jornada, v_obs)
      is distinct from (v_antes.hora_inicio, v_antes.hora_fin, v_antes.tipo_jornada, v_antes.observacion);

    if v_antes.estado = 'prevision' and v_antes.fecha <= v_hoy and v_propio then
      -- Confirmar la previsión: pasa a fichaje y guarda cuándo.
      perform set_config('coordinacion.fichaje_rpc', 'on', true);
      update coordinacion.registros_horarios
      set hora_inicio = p_hora_inicio, hora_fin = p_hora_fin, tipo_jornada = p_tipo_jornada,
          observacion = v_obs, estado = 'fichaje', fichado_en = now(), fichado_por = auth.uid()
      where id = p_id;
      perform set_config('coordinacion.fichaje_rpc', '', true);
      return p_id;
    end if;

    if not v_cambia then
      return p_id;
    end if;
    if (not v_propio or (v_antes.estado = 'fichaje' and v_antes.fecha < v_hoy)) and v_motivo is null then
      raise exception 'Indica el motivo del cambio.' using errcode = '22023';
    end if;

    perform set_config('coordinacion.fichaje_rpc', 'on', true);
    update coordinacion.registros_horarios
    set hora_inicio = p_hora_inicio, hora_fin = p_hora_fin, tipo_jornada = p_tipo_jornada,
        observacion = v_obs,
        editado = editado or v_motivo is not null,
        editado_en = now(), editado_por = auth.uid(),
        motivo_edicion = coalesce(v_motivo, motivo_edicion)
    where id = p_id;
    perform set_config('coordinacion.fichaje_rpc', '', true);
    return p_id;
  end if;

  -- Alta: siempre de uno mismo.
  if v_yo is null then
    raise exception 'Tu cuenta no está enlazada con una ficha de personal.' using errcode = '42501';
  end if;
  if p_fecha is null then
    raise exception 'Indica la fecha.' using errcode = '22023';
  end if;
  if coordinacion.fichaje_mes_cerrado(p_fecha) then
    raise exception 'El mes está cerrado: ya no se puede fichar en él.' using errcode = '42501';
  end if;

  if p_registro_id is not null or p_actividad_id is not null then
    select h.contrato_id, h.instalacion_id, h.puesto_id
      into v_contrato, v_instalacion, v_puesto
    from coordinacion.fichaje_horario(v_yo, p_fecha) h
    where (p_registro_id is not null and h.origen = 'registro' and h.id = p_registro_id)
       or (p_registro_id is null and h.origen = 'actividad' and h.id = p_actividad_id);
    if not found then
      raise exception 'Ese horario no es tuyo para ese día.' using errcode = '42501';
    end if;
    if p_registro_id is not null then
      select r.actividad_id into v_actividad from coordinacion.registros r where r.id = p_registro_id;
    else
      v_actividad := p_actividad_id;
    end if;
  else
    v_instalacion := p_instalacion_id;
    v_puesto := p_puesto_id;
    select array_agg(o.contrato_id) into v_contratos
    from coordinacion.fichaje_instalaciones(v_yo, p_fecha) o
    where o.instalacion_id = p_instalacion_id
      and (p_contrato_id is null or o.contrato_id = p_contrato_id);
    if v_contratos is null then
      raise exception 'No tienes asignada esa instalación en esa fecha.' using errcode = '42501';
    end if;
    if array_length(v_contratos, 1) > 1 then
      raise exception 'Elige el contrato.' using errcode = '22023';
    end if;
    v_contrato := v_contratos[1];
    if not exists (select 1 from coordinacion.fichaje_puestos(v_yo, p_fecha) o where o.puesto_id = p_puesto_id) then
      raise exception 'Ese puesto no está en tu vida laboral en esa fecha.' using errcode = '42501';
    end if;
  end if;

  if exists (
    select 1 from coordinacion.registros_horarios f
    where f.origen = 'fichaje' and not f.eliminado and f.personal_id = v_yo and f.fecha = p_fecha
      and (f.hora_inicio = p_hora_inicio or f.registro_id = p_registro_id
        or (p_registro_id is null and f.actividad_id = p_actividad_id))
  ) then
    raise exception 'Ese horario ya está fichado.' using errcode = '23505';
  end if;

  select p.personal, nullif(btrim(p.dni), '') into v_nombre, v_dni
  from coordinacion.personal p where p.id = v_yo;
  if v_dni is null then
    raise exception 'Tu ficha no tiene DNI: avisa a administración.' using errcode = '22023';
  end if;

  perform set_config('coordinacion.fichaje_rpc', 'on', true);
  insert into coordinacion.registros_horarios (
    personal, dni, centro, instalacion_id, puesto, puesto_id, personal_id, contrato_id,
    actividad_id, registro_id, fecha, hora_inicio, hora_fin, tipo_jornada, observacion,
    origen, estado, fichado_en, fichado_por
  )
  values (
    v_nombre, v_dni,
    coalesce((select i.instalacion from coordinacion.instalaciones i where i.id = v_instalacion), 'Sin instalación'),
    v_instalacion,
    coalesce((select pu.puesto from coordinacion.puestos pu where pu.id = v_puesto), 'Sin puesto'),
    v_puesto, v_yo, v_contrato, v_actividad, p_registro_id, p_fecha, p_hora_inicio, p_hora_fin,
    p_tipo_jornada, v_obs, 'fichaje',
    case when p_fecha > v_hoy then 'prevision' else 'fichaje' end,
    now(), auth.uid()
  )
  returning id into v_id;
  perform set_config('coordinacion.fichaje_rpc', '', true);
  return v_id;
end;
$$;

-- Borrado lógico, con las mismas reglas que un cambio.
create or replace function coordinacion.fichaje_borrar(p_id integer, p_motivo text default null)
returns void
language plpgsql security definer
set search_path = coordinacion, extensions
as $$
declare
  v_antes coordinacion.registros_horarios;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_propio boolean;
  v_gestor boolean;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión.' using errcode = '42501';
  end if;
  select * into v_antes from coordinacion.registros_horarios where id = p_id for update;
  if not found or v_antes.origen <> 'fichaje' or v_antes.eliminado then
    raise exception 'El fichaje no existe.' using errcode = 'P0002';
  end if;
  v_propio := coalesce(v_antes.personal_id = coordinacion.fichaje_mi_persona(), false);
  v_gestor := coalesce(coordinacion.can_manage_coordinacion_contrato(v_antes.contrato_id), false);
  if not (v_propio or v_gestor) then
    raise exception 'No tienes acceso a este fichaje.' using errcode = '42501';
  end if;
  if not v_gestor and coordinacion.fichaje_mes_cerrado(v_antes.fecha) then
    raise exception 'El mes está cerrado: ya solo se puede consultar.' using errcode = '42501';
  end if;
  if (not v_propio or (v_antes.estado = 'fichaje' and v_antes.fecha < coordinacion.fichaje_hoy()))
     and v_motivo is null then
    raise exception 'Indica el motivo.' using errcode = '22023';
  end if;
  perform set_config('coordinacion.fichaje_rpc', 'on', true);
  update coordinacion.registros_horarios
  set eliminado = true, editado = true, editado_en = now(), editado_por = auth.uid(),
      motivo_edicion = coalesce(v_motivo, motivo_edicion)
  where id = p_id;
  perform set_config('coordinacion.fichaje_rpc', '', true);
end;
$$;

-- 7 · Las previsiones no cuentan en el resumen de Control personal ----------------
do $$
declare
  v_def text := pg_get_functiondef('coordinacion.get_control_records_summary(date,date,text,text,text)'::regprocedure);
  v_marca text := '(p_date_from is null or r.fecha >= p_date_from)';
begin
  if position('r.estado = ''fichaje''' in v_def) = 0 then
    if position(v_marca in v_def) = 0 then
      raise exception 'get_control_records_summary ha cambiado: revisar a mano.';
    end if;
    execute replace(v_def, v_marca,
      'r.estado = ''fichaje'' and not (r.origen = ''fichaje'' and r.eliminado) and ' || v_marca);
  end if;
end $$;

-- 8 · Permisos -------------------------------------------------------------------
revoke all on function
  coordinacion.fichaje_proteger(), coordinacion.fichaje_historial(), coordinacion.fichaje_hoy(),
  coordinacion.fichaje_mes_cerrado(date), coordinacion.fichaje_mi_persona(),
  coordinacion.fichaje_instalaciones(integer, date), coordinacion.fichaje_puestos(integer, date),
  coordinacion.fichaje_horario(integer, date), coordinacion.fichaje_mi_dia(date),
  coordinacion.fichaje_mi_mes(date), coordinacion.fichaje_mis_opciones(date),
  coordinacion.fichaje_guardar(date, time, time, text, text, bigint, bigint, integer, integer, integer, integer, text),
  coordinacion.fichaje_borrar(integer, text)
from public, anon, authenticated;

grant execute on function
  coordinacion.fichaje_hoy(),
  coordinacion.fichaje_mi_dia(date), coordinacion.fichaje_mi_mes(date),
  coordinacion.fichaje_mis_opciones(date),
  coordinacion.fichaje_guardar(date, time, time, text, text, bigint, bigint, integer, integer, integer, integer, text),
  coordinacion.fichaje_borrar(integer, text)
to authenticated;

notify pgrst, 'reload schema';
