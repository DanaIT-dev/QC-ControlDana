import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObjectsView } from '../app/objects/objects-view';

const updatePropertyObject = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => {
  let params = new URLSearchParams();
  const listeners = new Set<() => void>();
  return {
    current: () => params,
    replace(href: string) {
      params = new URL(href, 'http://127.0.0.1').searchParams;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset() {
      params = new URLSearchParams();
      listeners.clear();
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: (href: string) => navigation.replace(href),
    push: (href: string) => navigation.replace(href),
  }),
  useSearchParams: () => {
    const [, setVersion] = useState(0);
    useEffect(() => navigation.subscribe(() => setVersion((value) => value + 1)), []);
    return navigation.current();
  },
}));

vi.mock('../lib/objects-api', async () => {
  const actual = await vi.importActual<typeof import('../lib/objects-api')>('../lib/objects-api');
  return {
    ...actual,
    updatePropertyObject: (...args: unknown[]) => updatePropertyObject(...args),
  };
});

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const directory = {
  items: [
    {
      id: 'object-1',
      name: 'E2E даты',
      address: 'Минск',
      commissionedAt: null,
      warrantyEndsAt: null,
      active: true,
      version: 1,
      responsibleEngineer: null,
      responsibleEngineers: [],
    },
  ],
  page: 1,
  pageSize: 20,
  totalCount: 1,
  totalPages: 1,
  responsibleEngineerOptions: [],
  canCreate: true,
  canEdit: true,
  createEngineerOptions: [],
};

afterEach(() => {
  cleanup();
  navigation.reset();
  updatePropertyObject.mockReset();
  vi.unstubAllGlobals();
});

function renderView() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return render(<ObjectsView csrfToken="csrf" canManageLinks={false} />, { wrapper: Wrapper });
}

describe('object editor during a directory reload', () => {
  it('keeps a typed acceptance date when the next directory query has not resolved', async () => {
    let objectRequests = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (!url.includes('/api/objects')) {
          return Promise.resolve(new Response('{}', { status: 200 }));
        }
        objectRequests += 1;
        if (objectRequests === 1) {
          return Promise.resolve(
            new Response(JSON.stringify(directory), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    updatePropertyObject.mockResolvedValue({
      id: 'object-1',
      name: 'E2E даты',
      address: 'Минск',
      commissionedAt: '2024-03-15',
      warrantyEndsAt: null,
      active: true,
      version: 2,
    });
    renderView();
    const editButtons = await screen.findAllByRole('button', { name: 'Редактировать' });
    fireEvent.click(editButtons[0]!);
    const commissioned = screen.getByRole('textbox', {
      name: 'Дата приёмки в эксплуатацию',
    });
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(commissioned, '15.03.2024');
    fireEvent.input(commissioned, { target: commissioned });
    fireEvent.blur(commissioned);
    fireEvent.change(screen.getByLabelText('Поиск по объектам'), {
      target: { value: 'E2E даты' },
    });
    await waitFor(() => expect(objectRequests).toBeGreaterThan(1));
    expect(commissioned).toHaveValue('15.03.2024');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(updatePropertyObject).toHaveBeenCalled());
    expect(updatePropertyObject).toHaveBeenCalledWith(
      'csrf',
      'object-1',
      expect.objectContaining({ commissionedAt: '2024-03-15' }),
    );
  });
});
