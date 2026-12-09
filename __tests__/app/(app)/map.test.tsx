import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { auth, membership, organization, resetAuth } from '../../_helpers/auth';
import { es, renderApp } from '../../_helpers/render';
import { confirmMock, notify } from '../../_helpers/ui';

const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => router }));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
jest.mock('@/lib/confirm', () => ({
  get confirm() {
    return confirmMock;
  },
}));
jest.mock('@/lib/notify', () => ({
  get notify() {
    return notify;
  },
}));

const rpc = jest.fn();
jest.mock('@/lib/supabase/client', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));

const importLibrary = jest.fn();
jest.mock('@googlemaps/js-api-loader', () => ({
  importLibrary: (...args: unknown[]) => importLibrary(...args),
  setOptions: jest.fn(),
}));

import MapPage from '@/app/(app)/map/page';

// Google Maps de mentira: cada Marker guarda su handler de click y el
// InfoWindow cuelga su contenido del body al abrirse.
type FakeMarker = { opts: { title?: string; clickable?: boolean }; click: () => void; setMap: jest.Mock };
let markers: FakeMarker[] = [];
const fitBounds = jest.fn();
const closeInfo = jest.fn();
const installGoogle = () => {
  markers = [];
  (globalThis as unknown as { google: unknown }).google = {
    maps: {
      LatLngBounds: jest.fn(() => ({ extend: jest.fn() })),
      Point: jest.fn(),
      SymbolPath: { CIRCLE: 0 },
      InfoWindow: jest.fn(({ content }: { content: HTMLElement }) => ({
        open: () => document.body.append(content),
        close: closeInfo,
      })),
      Marker: jest.fn((opts: { title: string }) => {
        const marker: FakeMarker = { opts, click: () => {}, setMap: jest.fn() };
        Object.assign(marker, {
          addListener: (_e: string, cb: () => void) => {
            marker.click = cb;
            return { remove: jest.fn() };
          },
        });
        markers.push(marker);
        return marker;
      }),
    },
  };
  importLibrary.mockResolvedValue({ Map: jest.fn(() => ({ fitBounds })) });
};

const loc = (organization_id: number, over: Record<string, unknown> = {}) => ({
  organization_id,
  country: 'Argentina',
  state: 'Mendoza',
  city: 'Capital',
  latitude: -32.89,
  longitude: -68.83,
  ...over,
});

const show = async () => {
  const view = renderApp(<MapPage />);
  await act(async () => {});
  return view;
};

beforeEach(() => {
  jest.clearAllMocks();
  installGoogle();
  resetAuth({
    allOrganizations: [
      organization({ id: '9', name: 'Cafe Lila' }),
      organization({ id: '4', name: 'Panaderia Rosa' }),
    ],
    userOrganizations: [membership({ organization_id: '9' })],
  });
  confirmMock.mockResolvedValue(true);
});

it('pone un pin por sucursal ubicada de un club listado y los encuadra', async () => {
  rpc.mockResolvedValue({
    data: [
      loc(9),
      loc(4, { city: null }),
      loc(4, { latitude: null }), // sin coordenadas
      loc(77), // club que Explorar no lista
    ],
    error: null,
  });
  const { unmount } = await show();
  expect(markers.map((m) => m.opts.title)).toEqual(['Cafe Lila', 'Panaderia Rosa']);
  expect(markers[0].opts).toMatchObject({ icon: { fillColor: '#6627F5' } });
  expect(fitBounds).toHaveBeenCalled();
  unmount();
  expect(markers[0].setMap).toHaveBeenCalledWith(null);
});

it('el miembro va al club y el que no lo es confirma el alta', async () => {
  rpc.mockResolvedValue({ data: [loc(9), loc(4, { city: null })], error: null });
  await show();

  act(() => markers[0].click());
  await userEvent.click(screen.getByRole('button', { name: /Cafe Lila/ }));
  expect(router.push).toHaveBeenCalledWith('/organization/9');
  expect(
    screen.getByText(es('map.openClub', { place: 'Capital, Mendoza' })),
  ).toBeInTheDocument();

  act(() => markers[1].click());
  expect(screen.getByText(es('map.joinClub', { place: 'Mendoza' }))).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /Panaderia Rosa/ }));
  await waitFor(() => expect(auth.joinOrganization).toHaveBeenCalledWith('4'));
  expect(closeInfo).toHaveBeenCalled();
});

describe('punto azul de mi ubicacion', () => {
  const query = jest.fn();
  const getCurrentPosition = jest.fn();
  beforeEach(() => {
    Object.defineProperty(navigator, 'permissions', { value: { query }, configurable: true });
    Object.defineProperty(navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
    });
    getCurrentPosition.mockImplementation((ok: (p: unknown) => void) =>
      ok({ coords: { latitude: -32.9, longitude: -68.8 } }),
    );
    rpc.mockReturnValue(new Promise(() => {}));
  });
  afterEach(() => {
    delete (navigator as { permissions?: unknown }).permissions;
  });
  const dots = () => markers.filter((m) => m.opts.clickable === false);

  it('aparece si el permiso ya estaba dado y se va al salir', async () => {
    query.mockResolvedValue({ state: 'granted' });
    const { unmount } = await show();
    expect(dots()).toHaveLength(1);
    unmount();
    expect(dots()[0].setMap).toHaveBeenCalledWith(null);
  });

  it('no pide el permiso: sin él no hay punto', async () => {
    query.mockResolvedValue({ state: 'prompt' });
    await show();
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(dots()).toHaveLength(0);
  });

  it('ignora la posicion que llega despues de salir y los errores del query', async () => {
    let send!: () => void;
    getCurrentPosition.mockImplementation((ok: (p: unknown) => void) => {
      send = () => ok({ coords: { latitude: 0, longitude: 0 } });
    });
    query.mockResolvedValue({ state: 'granted' });
    const { unmount } = await show();
    unmount();
    send();
    expect(dots()).toHaveLength(0);

    let grant!: () => void;
    getCurrentPosition.mockClear();
    query.mockReturnValue(new Promise((ok) => (grant = () => ok({ state: 'granted' }))));
    const late = await show();
    late.unmount();
    await act(async () => grant());
    expect(getCurrentPosition).not.toHaveBeenCalled();

    query.mockRejectedValue(new Error('no'));
    await show();
    expect(dots()).toHaveLength(0);
  });
});

it('si el alta tira, avisa el error igual que un { error }', async () => {
  auth.joinOrganization.mockRejectedValueOnce(new Error('red'));
  rpc.mockResolvedValue({ data: [loc(4)], error: null });
  await show();
  act(() => markers[0].click());
  await userEvent.click(screen.getByRole('button', { name: /Panaderia Rosa/ }));
  await waitFor(() => expect(notify.error).toHaveBeenCalled());
});

it('sin ubicaciones avisa y no pone pines', async () => {
  rpc.mockResolvedValue({ data: null, error: null });
  await show();
  expect(screen.getByText(es('map.empty'))).toBeInTheDocument();
  expect(markers).toHaveLength(0);
});

it('si Google Maps no carga lo dice', async () => {
  importLibrary.mockRejectedValue(new Error('key'));
  rpc.mockReturnValue(new Promise(() => {}));
  await show();
  expect(screen.getByText(es('map.unavailable'))).toBeInTheDocument();
});

it('muestra el spinner mientras carga e ignora lo que llega despues de salir', async () => {
  let resolve!: (v: unknown) => void;
  rpc.mockReturnValue(new Promise((r) => (resolve = r)));
  let loadMaps!: (v: unknown) => void;
  importLibrary.mockReturnValue(new Promise((r) => (loadMaps = r)));
  const { unmount } = renderApp(<MapPage />);
  expect(screen.getByRole('progressbar')).toBeInTheDocument();
  unmount();
  await act(async () => {
    resolve({ data: [loc(9)], error: null });
    loadMaps({ Map: jest.fn() });
  });
  expect(markers).toHaveLength(0);
});

it('con el mapa listo espera las ubicaciones antes de poner pines', async () => {
  rpc.mockReturnValue(new Promise(() => {}));
  await show();
  expect(markers).toHaveLength(0);
  expect(fitBounds).not.toHaveBeenCalled();
});
