-- Pasar lista de Concilia desde ficha.edpsl.es. Idempotente.
--
-- Quién entra: personal con actividad en fechas (activa o no) en los contratos en vigor
-- «Apertura Centros» y «Concilia Oviedo …», en los centros de esa actividad.
--   · Puesto «Coordinación Concilia»: todos los centros, ficha completa y alumnado.
--   · Puesto «Coordinación Centro»: ficha completa y alumnado, sólo de sus centros.
--   · Resto: lista, avisos y recogida de sus centros.
-- Administración y coordinación del portal: todo.
-- Las tablas de Concilia siguen cerradas: sólo se llega por estas funciones.

create or replace function coordinacion.lista_centro_norm(p_texto text)
returns text language sql immutable set search_path = coordinacion, pg_temp as $$
  select regexp_replace(
    regexp_replace(coordinacion.texto_comparable(p_texto), '^(ceip|cp|colegio) ', ''),
    ' ?\(nee\)$', '')
$$;

-- Centros de Concilia (con alumnado de curso o de vacaciones) y lo que puede hacer en cada uno.
create or replace function coordinacion.lista_permisos()
returns table (centro_id integer, completo boolean)
language sql stable security definer set search_path = public, coordinacion, pg_temp as $$
  with concilia as (
    select i.id, i.instalacion from coordinacion.instalaciones i
    where exists (select 1 from coordinacion.concilia_lectivo_usuarios u where u.centro_id = i.id and u.activo)
       or coordinacion.lista_centro_norm(i.instalacion) in (
            select coordinacion.lista_centro_norm(c.centro) from coordinacion.concilia_usuarios c)
  ),
  oficina as (
    select coalesce((select public.current_user_is_admin()), false)
        or exists (select 1 from public.personal yo
                   where yo.id = public.current_personal_id() and yo.activo
                     and lower(coalesce(yo.role, '')) in ('coordinador', 'coordinator')) as si
  ),
  mias as (
    select a.instalacion_id, q.puesto
    from coordinacion.actividades a
    join coordinacion.contratos k on k.id = a.contrato_id
    left join coordinacion.puestos q on q.id = a.puesto_id
    where a.personal_id = coordinacion.fichaje_mi_persona()
      and coordinacion.fichaje_hoy() between a.fecha_inicio and coalesce(a.fecha_fin, coordinacion.fichaje_hoy())
      and k.activo and (k.contrato = 'Apertura Centros' or k.contrato like 'Concilia Oviedo%')
  )
  select c.id, bool_or(t.completo)
  from concilia c
  join (
    select null::integer as instalacion_id, true as completo from oficina where si
    union all
    select null, true from mias where puesto = 'Coordinación Concilia'
    union all
    select m.instalacion_id, m.puesto in ('Coordinación Centro', 'Coordinación Concilia')
    from mias m where m.instalacion_id is not null
  ) t on t.instalacion_id is null or t.instalacion_id = c.id
  group by c.id
$$;

create or replace function coordinacion.fichaje_lista_centros()
returns table (centro_id integer, instalacion text, completo boolean)
language sql stable security definer set search_path = coordinacion, pg_temp as $$
  select p.centro_id, i.instalacion::text, p.completo
  from coordinacion.lista_permisos() p
  join coordinacion.instalaciones i on i.id = p.centro_id
  order by i.instalacion
$$;

-- Devuelve si tiene ficha completa en el centro; si el centro no es suyo, error.
create or replace function coordinacion.lista_exigir(p_centro_id integer)
returns boolean language plpgsql stable security definer set search_path = coordinacion, pg_temp as $$
declare v_completo boolean;
begin
  select p.completo into v_completo from coordinacion.lista_permisos() p where p.centro_id = p_centro_id;
  if not found then
    raise exception 'No tienes acceso a ese centro.' using errcode = '42501';
  end if;
  return v_completo;
end $$;

create or replace function coordinacion.fichaje_lista_dia(p_centro_id integer, p_fecha date)
returns jsonb language plpgsql stable security definer set search_path = public, coordinacion, pg_temp as $$
declare
  v_completo boolean := coordinacion.lista_exigir(p_centro_id);
  v_hoy date := coordinacion.fichaje_hoy();
  v_centro text;
  v_vacaciones jsonb;
  v_curso jsonb := '[]';
begin
  if p_fecha is null then
    raise exception 'Falta la fecha.' using errcode = '22023';
  end if;
  select coordinacion.lista_centro_norm(i.instalacion) into v_centro
  from coordinacion.instalaciones i where i.id = p_centro_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'nombre', c.alumnado, 'edad', c.edad, 'grupo', c.grupo,
           'comedor', coalesce(c.comedor, false), 'nee', nullif(btrim(c.nee), '') is not null,
           'se_va_solo', c.autoriza_se_va_solo, 'salidas', c.autoriza_salidas_centro,
           'imagenes', c.autoriza_imagenes,
           'presente', exists (select 1 from coordinacion.concilia_usuarios_asistencias x
                               where x.usuario_id = c.id and x.fecha = p_fecha and x.presente)
         ) order by c.alumnado, c.id), '[]')
    into v_vacaciones
  from coordinacion.concilia_usuarios c
  where extract(isodow from p_fecha) <= 5
    and coordinacion.lista_centro_norm(c.centro) = v_centro
    and p_fecha between c.fecha_inicial and public.concilia_dias_fin(c.fecha_inicial, c.fecha_final);

  -- En vacaciones manda la lista de vacaciones; en festivo no hay curso.
  if v_vacaciones = '[]'::jsonb
     and not exists (select 1 from public.tbl_empresas_festivos f where f.activo and f.fecha = p_fecha) then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', u.id, 'turno', h.turno, 'nombre', concat_ws(' ', u.apellidos || ',', u.nombre), 'edad', u.edad,
             'alergias', u.alergias, 'observaciones', u.observaciones,
             'autorizados', (select coalesce(jsonb_agg(jsonb_build_object('nombre', z.nombre, 'dni', z.dni)), '[]')
                             from (values (u.autorizado_1_nombre, u.autorizado_1_dni),
                                          (u.autorizado_2_nombre, u.autorizado_2_dni),
                                          (u.autorizado_3_nombre, u.autorizado_3_dni)) z(nombre, dni)
                             where coalesce(z.nombre, z.dni) is not null),
             'se_va_solo', u.autoriza_se_va_solo, 'salidas', u.autoriza_salidas_centro,
             'imagenes', u.autoriza_imagenes,
             'presente', exists (select 1 from coordinacion.concilia_lectivo_asistencias x
                                 where x.lectivo_usuario_id = u.id and x.fecha = p_fecha
                                   and x.turno = h.turno and x.presente)
           ) order by h.turno_orden, u.apellidos, u.nombre), '[]')
      into v_curso
    from coordinacion.concilia_lectivo_usuarios u
    join coordinacion.concilia_lectivo_horarios h on h.lectivo_usuario_id = u.id and h.matriculado
      and h.dia_semana = (array['lunes','martes','miercoles','jueves','viernes','sabado','domingo'])[extract(isodow from p_fecha)::integer]
    where u.centro_id = p_centro_id and u.activo;
  end if;

  return jsonb_build_object(
    'completo', v_completo,
    -- Se marca en la semana en curso, hasta hoy.
    'puede_marcar', p_fecha between date_trunc('week', v_hoy)::date and v_hoy,
    'vacaciones', v_vacaciones,
    'curso', v_curso);
end $$;

create or replace function coordinacion.fichaje_lista_marcar(
  p_tipo text, p_id bigint, p_fecha date, p_turno text, p_presente boolean)
returns void language plpgsql security definer set search_path = public, coordinacion, pg_temp as $$
declare
  v_hoy date := coordinacion.fichaje_hoy();
  v_centro integer;
  v_dia text;
begin
  if p_id is null or p_presente is null or p_fecha is null
     or p_fecha not between date_trunc('week', v_hoy)::date and v_hoy then
    raise exception 'Sólo se pasa lista de esta semana, hasta hoy.' using errcode = '22023';
  end if;
  if p_tipo = 'vacaciones' then
    select p.centro_id into v_centro
    from coordinacion.concilia_usuarios c
    join coordinacion.instalaciones i
      on coordinacion.lista_centro_norm(i.instalacion) = coordinacion.lista_centro_norm(c.centro)
    join coordinacion.lista_permisos() p on p.centro_id = i.id
    where c.id = p_id and extract(isodow from p_fecha) <= 5
      and p_fecha between c.fecha_inicial and public.concilia_dias_fin(c.fecha_inicial, c.fecha_final)
    limit 1;
    if v_centro is null then
      raise exception 'No puedes pasar lista a ese alumno ese día.' using errcode = '42501';
    end if;
    if p_presente then
      insert into coordinacion.concilia_usuarios_asistencias (usuario_id, fecha, presente)
      values (p_id, p_fecha, true)
      on conflict (usuario_id, fecha) do update set presente = true;
    else
      delete from coordinacion.concilia_usuarios_asistencias where usuario_id = p_id and fecha = p_fecha;
    end if;
  elsif p_tipo = 'curso' then
    select u.centro_id into v_centro from coordinacion.concilia_lectivo_usuarios u where u.id = p_id and u.activo;
    perform coordinacion.lista_exigir(v_centro);
    v_dia := (array['lunes','martes','miercoles','jueves','viernes','sabado','domingo'])[extract(isodow from p_fecha)::integer];
    if not exists (select 1 from coordinacion.concilia_lectivo_horarios h
                   where h.lectivo_usuario_id = p_id and h.dia_semana = v_dia and h.turno = p_turno and h.matriculado) then
      raise exception 'El alumno no está matriculado en ese turno.' using errcode = '22023';
    end if;
    insert into coordinacion.concilia_lectivo_asistencias (lectivo_usuario_id, centro_id, fecha, dia_semana, turno, presente)
    values (p_id, v_centro, p_fecha, v_dia, p_turno, p_presente)
    on conflict (lectivo_usuario_id, fecha, turno) do update set presente = excluded.presente;
  else
    raise exception 'Lista no válida.' using errcode = '22023';
  end if;
end $$;

-- Alumnado (sólo coordinación). Vacaciones: una línea por niño y centro, la inscripción más reciente.
create or replace function coordinacion.fichaje_alumnos(p_centro_id integer)
returns table (tipo text, id bigint, nombre text, detalle text)
language plpgsql stable security definer set search_path = coordinacion, pg_temp as $$
declare v_centro text;
begin
  if not coordinacion.lista_exigir(p_centro_id) then
    raise exception 'El alumnado es sólo para coordinación.' using errcode = '42501';
  end if;
  select coordinacion.lista_centro_norm(i.instalacion) into v_centro
  from coordinacion.instalaciones i where i.id = p_centro_id;
  return query
    select 'curso', u.id::bigint, concat_ws(' ', u.apellidos || ',', u.nombre),
           case when u.activo then 'Curso ' || u.curso_escolar else 'Curso · baja' end
    from coordinacion.concilia_lectivo_usuarios u
    where u.centro_id = p_centro_id
    union all
    select 'vacaciones', v.id, v.alumnado, 'Vacaciones · ' || coalesce(v.semana, '')
    from (select distinct on (coalesce(c.codigo_persona::text, c.alumnado)) c.id::bigint, c.alumnado::text, c.semana::text
          from coordinacion.concilia_usuarios c
          where coordinacion.lista_centro_norm(c.centro) = v_centro
          order by coalesce(c.codigo_persona::text, c.alumnado), c.fecha_inicial desc nulls last) v
    order by 3;
end $$;

-- Centro de un alumno, comprobando que quien pregunta tiene ficha completa allí.
create or replace function coordinacion.lista_exigir_alumno(p_tipo text, p_id bigint)
returns void language plpgsql stable security definer set search_path = coordinacion, pg_temp as $$
declare v_ok boolean;
begin
  if p_tipo = 'curso' then
    select p.completo into v_ok from coordinacion.concilia_lectivo_usuarios u
    join coordinacion.lista_permisos() p on p.centro_id = u.centro_id where u.id = p_id;
  elsif p_tipo = 'vacaciones' then
    select bool_or(p.completo) into v_ok from coordinacion.concilia_usuarios c
    join coordinacion.instalaciones i
      on coordinacion.lista_centro_norm(i.instalacion) = coordinacion.lista_centro_norm(c.centro)
    join coordinacion.lista_permisos() p on p.centro_id = i.id where c.id = p_id;
  end if;
  if v_ok is not true then
    raise exception 'No tienes acceso a esa ficha.' using errcode = '42501';
  end if;
end $$;

create or replace function coordinacion.fichaje_alumno(p_tipo text, p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = coordinacion, pg_temp as $$
begin
  perform coordinacion.lista_exigir_alumno(p_tipo, p_id);
  if p_tipo = 'curso' then
    return (select to_jsonb(x) from (
      select u.nombre, u.apellidos, u.edad, u.activo, u.telefono_1, u.telefono_2, u.correo_electronico,
             u.alergias, u.observaciones,
             u.autorizado_1_nombre, u.autorizado_1_dni, u.autorizado_2_nombre, u.autorizado_2_dni,
             u.autorizado_3_nombre, u.autorizado_3_dni,
             u.autoriza_se_va_solo, u.autoriza_salidas_centro, u.autoriza_imagenes
      from coordinacion.concilia_lectivo_usuarios u where u.id = p_id) x);
  end if;
  return (select to_jsonb(x) from (
    select c.nombre, c.apellidos, c.edad, c.fecha_nacimiento, c.documento, c.movil, c.mail,
           c.grupo, coalesce(c.comedor, false) as comedor, nullif(btrim(c.nee), '') is not null as nee,
           c.autoriza_se_va_solo, c.autoriza_salidas_centro, c.autoriza_imagenes
    from coordinacion.concilia_usuarios c where c.id = p_id) x);
end $$;

-- Modifica la ficha. No da altas ni bajas de registros, ni cambia de centro, semana o fechas.
-- Sólo toca los campos que vengan en p_datos.
create or replace function coordinacion.fichaje_alumno_guardar(p_tipo text, p_id bigint, p_datos jsonb)
returns void language plpgsql security definer set search_path = coordinacion, pg_temp as $$
declare
  d jsonb := coalesce(p_datos, '{}');
  v_edad text := nullif(btrim(coalesce(d ->> 'edad', '')), '');
  v_grupo text := nullif(btrim(coalesce(d ->> 'grupo', '')), '');
begin
  perform coordinacion.lista_exigir_alumno(p_tipo, p_id);
  if (d ? 'nombre' and btrim(coalesce(d ->> 'nombre', '')) = '')
     or (d ? 'apellidos' and btrim(coalesce(d ->> 'apellidos', '')) = '') then
    raise exception 'Nombre y apellidos son obligatorios.' using errcode = '22023';
  end if;
  if v_edad is not null and v_edad !~ '^[0-9]{1,2}$' then
    raise exception 'Edad no válida.' using errcode = '22023';
  end if;
  if v_grupo is not null and v_grupo !~ '^(EI0[1-8]|PR(0[1-9]|1[0-5]))$' then
    raise exception 'Grupo no válido.' using errcode = '22023';
  end if;

  if p_tipo = 'curso' then
    update coordinacion.concilia_lectivo_usuarios u set
      nombre = case when d ? 'nombre' then btrim(d ->> 'nombre') else u.nombre end,
      apellidos = case when d ? 'apellidos' then btrim(d ->> 'apellidos') else u.apellidos end,
      edad = case when d ? 'edad' then v_edad::integer else u.edad end,
      activo = case when d ? 'activo' then coalesce((d ->> 'activo')::boolean, u.activo) else u.activo end,
      telefono_1 = case when d ? 'telefono_1' then nullif(btrim(d ->> 'telefono_1'), '') else u.telefono_1 end,
      telefono_2 = case when d ? 'telefono_2' then nullif(btrim(d ->> 'telefono_2'), '') else u.telefono_2 end,
      correo_electronico = case when d ? 'correo_electronico' then nullif(btrim(d ->> 'correo_electronico'), '') else u.correo_electronico end,
      alergias = case when d ? 'alergias' then nullif(btrim(d ->> 'alergias'), '') else u.alergias end,
      observaciones = case when d ? 'observaciones' then nullif(btrim(d ->> 'observaciones'), '') else u.observaciones end,
      autorizado_1_nombre = case when d ? 'autorizado_1_nombre' then nullif(btrim(d ->> 'autorizado_1_nombre'), '') else u.autorizado_1_nombre end,
      autorizado_1_dni = case when d ? 'autorizado_1_dni' then nullif(btrim(d ->> 'autorizado_1_dni'), '') else u.autorizado_1_dni end,
      autorizado_2_nombre = case when d ? 'autorizado_2_nombre' then nullif(btrim(d ->> 'autorizado_2_nombre'), '') else u.autorizado_2_nombre end,
      autorizado_2_dni = case when d ? 'autorizado_2_dni' then nullif(btrim(d ->> 'autorizado_2_dni'), '') else u.autorizado_2_dni end,
      autorizado_3_nombre = case when d ? 'autorizado_3_nombre' then nullif(btrim(d ->> 'autorizado_3_nombre'), '') else u.autorizado_3_nombre end,
      autorizado_3_dni = case when d ? 'autorizado_3_dni' then nullif(btrim(d ->> 'autorizado_3_dni'), '') else u.autorizado_3_dni end,
      autoriza_se_va_solo = case when d ? 'autoriza_se_va_solo' then (d ->> 'autoriza_se_va_solo')::boolean else u.autoriza_se_va_solo end,
      autoriza_salidas_centro = case when d ? 'autoriza_salidas_centro' then (d ->> 'autoriza_salidas_centro')::boolean else u.autoriza_salidas_centro end,
      autoriza_imagenes = case when d ? 'autoriza_imagenes' then (d ->> 'autoriza_imagenes')::boolean else u.autoriza_imagenes end
    where u.id = p_id;
  else
    update coordinacion.concilia_usuarios c set
      nombre = case when d ? 'nombre' then btrim(d ->> 'nombre') else c.nombre end,
      apellidos = case when d ? 'apellidos' then btrim(d ->> 'apellidos') else c.apellidos end,
      alumnado = case when d ? 'nombre' or d ? 'apellidos'
        then btrim(concat_ws(' ', coalesce(d ->> 'nombre', c.nombre), coalesce(d ->> 'apellidos', c.apellidos)))
        else c.alumnado end,
      edad = case when d ? 'edad' then v_edad else c.edad end,
      fecha_nacimiento = case when d ? 'fecha_nacimiento' then nullif(d ->> 'fecha_nacimiento', '')::date else c.fecha_nacimiento end,
      documento = case when d ? 'documento' then nullif(btrim(d ->> 'documento'), '') else c.documento end,
      movil = case when d ? 'movil' then nullif(btrim(d ->> 'movil'), '') else c.movil end,
      mail = case when d ? 'mail' then nullif(btrim(d ->> 'mail'), '') else c.mail end,
      grupo = case when d ? 'grupo' then v_grupo else c.grupo end,
      comedor = case when d ? 'comedor' then coalesce((d ->> 'comedor')::boolean, false) else c.comedor end,
      nee = case when not d ? 'nee' then c.nee
                 when (d ->> 'nee')::boolean then coalesce(nullif(btrim(c.nee), ''), 'Si') end,
      autoriza_se_va_solo = case when d ? 'autoriza_se_va_solo' then (d ->> 'autoriza_se_va_solo')::boolean else c.autoriza_se_va_solo end,
      autoriza_salidas_centro = case when d ? 'autoriza_salidas_centro' then (d ->> 'autoriza_salidas_centro')::boolean else c.autoriza_salidas_centro end,
      autoriza_imagenes = case when d ? 'autoriza_imagenes' then (d ->> 'autoriza_imagenes')::boolean else c.autoriza_imagenes end
    where c.id = p_id;
  end if;
end $$;

-- Las auxiliares no se llaman desde fuera.
revoke all on function
  coordinacion.lista_centro_norm(text),
  coordinacion.lista_permisos(),
  coordinacion.lista_exigir(integer),
  coordinacion.lista_exigir_alumno(text, bigint)
from public, anon, authenticated;

revoke all on function
  coordinacion.fichaje_lista_centros(),
  coordinacion.fichaje_lista_dia(integer, date),
  coordinacion.fichaje_lista_marcar(text, bigint, date, text, boolean),
  coordinacion.fichaje_alumnos(integer),
  coordinacion.fichaje_alumno(text, bigint),
  coordinacion.fichaje_alumno_guardar(text, bigint, jsonb)
from public, anon;

grant execute on function
  coordinacion.fichaje_lista_centros(),
  coordinacion.fichaje_lista_dia(integer, date),
  coordinacion.fichaje_lista_marcar(text, bigint, date, text, boolean),
  coordinacion.fichaje_alumnos(integer),
  coordinacion.fichaje_alumno(text, bigint),
  coordinacion.fichaje_alumno_guardar(text, bigint, jsonb)
to authenticated;

notify pgrst, 'reload schema';
