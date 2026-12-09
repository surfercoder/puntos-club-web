'use client';

import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import { useRouter } from 'next/navigation';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import ScreenHeader from '@/components/ScreenHeader';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/contexts/AuthContext';
import { useI18n } from '@/contexts/I18nContext';
import { env } from '@/lib/env';
import { confirmJoin } from '@/lib/join-prompt';
import { loadLocations, type OrgLocation } from '@/lib/locations';
import { colors } from '@/lib/theme';
import type { Organization } from '@/types';

// Argentina entera hasta que llegan los pines y el mapa se acomoda a ellos.
const ARGENTINA = { lat: -38.4, lng: -63.6 };

type Pin = { key: string; org: Organization; lat: number; lng: number; place: string };

// Pin de Material ("place") en violeta, como el pinColor de la app.
const PIN_PATH =
  'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 010-5 2.5 2.5 0 010 5z';

// Un pin por sucursal con coordenadas de un club que Explorar muestra. La RPC
// no trae calle a proposito: la bajada es departamento y provincia.
function pinsFor(locations: OrgLocation[], orgs: Organization[]): Pin[] {
  const byId = new Map(orgs.map((org) => [org.id.toString(), org]));
  return locations.flatMap((loc, i) => {
    const org = byId.get(String(loc.organization_id));
    if (!org || loc.latitude == null || loc.longitude == null) return [];
    const place = [loc.city, loc.state].filter(Boolean).join(', ');
    return [{ key: `${org.id}-${i}`, org, lat: loc.latitude, lng: loc.longitude, place }];
  });
}

// ponytail: google.maps.Marker esta deprecado pero sin fecha de baja;
// AdvancedMarkerElement pide un Map ID creado en Google Cloud.
// Devuelve con que sacarlo: el listener y el pin se van juntos.
function addPin(map: google.maps.Map, pin: Pin, onClick: (marker: google.maps.Marker) => void) {
  const marker = new google.maps.Marker({
    map,
    position: pin,
    title: pin.org.name,
    icon: {
      path: PIN_PATH,
      fillColor: colors.violet,
      fillOpacity: 1,
      strokeColor: '#FFFFFF',
      strokeWeight: 1,
      scale: 1.8,
      anchor: new google.maps.Point(12, 22),
    },
  });
  const click = marker.addListener('click', () => onClick(marker));
  return () => {
    click.remove();
    marker.setMap(null);
  };
}

export default function MapPage() {
  const { allOrganizations, userOrganizations, joinOrganization } = useAuth();
  const { t, lang } = useI18n();
  const router = useRouter();
  const box = useRef<HTMLDivElement | null>(null);
  // El loader solo toma el primer setOptions: el mapa se arma una vez, con el
  // idioma de entrada.
  const mapLang = useRef(lang);
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const [failed, setFailed] = useState(false);
  const [locations, setLocations] = useState<OrgLocation[] | null>(null);
  const [selected, setSelected] = useState<{ pin: Pin; marker: google.maps.Marker } | null>(null);
  // El globo es un InfoWindow (el callout de la app); su contenido lo pinta
  // React con un portal sobre `el`. Se arma junto con el mapa.
  const [bubble, setBubble] = useState<{ info: google.maps.InfoWindow; el: HTMLDivElement } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    loadLocations().then((next) => {
      if (!cancelled) setLocations(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Misma key y loader que el buscador de direcciones (AddressInput).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Sin key el loader tira y cae en el aviso de abajo.
        setOptions({ key: env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY, language: mapLang.current });
        const { Map } = await importLibrary('maps');
        if (cancelled || !box.current) return;
        setMap(
          new Map(box.current, {
            center: ARGENTINA,
            zoom: 4,
            disableDefaultUI: true,
            zoomControl: true,
            clickableIcons: false,
          }),
        );
        const el = document.createElement('div');
        setBubble({ el, info: new google.maps.InfoWindow({ content: el, headerDisabled: true }) });
      } catch {
        // Key mal, adblocker o sin red.
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Punto azul solo si el permiso ya estaba dado ("Cerca de mí" lo pide):
  // abrir el mapa no dispara el pedido del navegador. Igual que la app.
  useEffect(() => {
    if (!map) return;
    let dot: google.maps.Marker | null = null;
    let cancelled = false;
    navigator.permissions
      ?.query({ name: 'geolocation' })
      .then(({ state }) => {
        if (cancelled || state !== 'granted') return;
        navigator.geolocation.getCurrentPosition(({ coords }) => {
          if (cancelled) return;
          dot = new google.maps.Marker({
            map,
            position: { lat: coords.latitude, lng: coords.longitude },
            clickable: false,
            icon: {
              path: google.maps.SymbolPath.CIRCLE,
              fillColor: '#4285F4',
              fillOpacity: 1,
              strokeColor: '#FFFFFF',
              strokeWeight: 2,
              scale: 7,
            },
          });
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      dot?.setMap(null);
    };
  }, [map]);

  // Pines + encuadre. Tocar un pin abre su globo; tocar el globo abre o une.
  useEffect(() => {
    if (!map || !locations) return;
    const pins = pinsFor(locations, allOrganizations);
    if (pins.length === 0) return;
    const bounds = new google.maps.LatLngBounds();
    const removers = pins.map((pin) => {
      bounds.extend(pin);
      return addPin(map, pin, (marker) => setSelected({ pin, marker }));
    });
    map.fitBounds(bounds, 60);
    return () => removers.forEach((remove) => remove());
  }, [map, locations, allOrganizations]);

  useEffect(() => {
    if (!map || !bubble || !selected) return;
    bubble.info.open({ map, anchor: selected.marker });
    return () => bubble.info.close();
  }, [map, bubble, selected]);

  const memberIds = new Set(userOrganizations.map((org) => org.organization_id.toString()));
  const empty = locations !== null && pinsFor(locations, allOrganizations).length === 0;

  const open = (org: Organization) => {
    if (memberIds.has(org.id.toString())) {
      router.push(`/organization/${org.id}`);
    } else {
      void confirmJoin(t, org, joinOrganization);
    }
  };

  const notice = failed ? t('map.unavailable') : empty ? t('map.empty') : null;

  return (
    <div className="flex h-dvh flex-col" style={{ backgroundColor: colors.bg }}>
      <ScreenHeader title={t('map.title')} subtitle={t('map.subtitle')} />
      <div className="relative flex-1">
        <div ref={box} data-testid="map" className="absolute inset-0" />
        {locations === null && !failed ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner size={32} color={colors.violet} />
          </div>
        ) : null}
        {notice ? (
          <p
            className="absolute inset-x-6 top-1/2 rounded-[14px] p-[14px] text-center text-[13.5px]"
            style={{ backgroundColor: colors.card, color: colors.slate }}
          >
            {notice}
          </p>
        ) : null}
        {bubble && selected
          ? createPortal(
              <button
                type="button"
                className="pressable block max-w-60 text-left"
                onClick={() => open(selected.pin.org)}
              >
                <span className="block truncate text-[15px] font-extrabold" style={{ color: colors.ink }}>
                  {selected.pin.org.name}
                </span>
                <span className="block text-[13px]" style={{ color: colors.slate }}>
                  {memberIds.has(selected.pin.org.id.toString())
                    ? t('map.openClub', { place: selected.pin.place })
                    : t('map.joinClub', { place: selected.pin.place })}
                </span>
              </button>,
              bubble.el,
            )
          : null}
      </div>
    </div>
  );
}
