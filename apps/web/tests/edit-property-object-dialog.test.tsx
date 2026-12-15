import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditPropertyObjectDialog } from '../components/edit-property-object-dialog';

const updatePropertyObject = vi.hoisted(() => vi.fn());

vi.mock('../lib/objects-api', () => ({
  updatePropertyObject: (...args: unknown[]) => updatePropertyObject(...args),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

afterEach(() => {
  cleanup();
  updatePropertyObject.mockReset();
});

function renderDialog() {
  updatePropertyObject.mockResolvedValue({
    id: 'object-1',
    name: 'E2E даты',
    address: 'Минск',
    commissionedAt: '2024-03-15',
    warrantyEndsAt: '2029-03-15',
    active: true,
    version: 2,
  });
  render(
    <EditPropertyObjectDialog
      csrfToken="csrf"
      engineers={[]}
      target={{
        id: 'object-1',
        version: 1,
        name: 'E2E даты',
        address: 'Минск',
        active: true,
        commissionedAt: null,
        warrantyEndsAt: null,
        responsibleEngineerIds: [],
      }}
      onClose={() => undefined}
      onSaved={() => undefined}
    />,
  );
}

function fillControlled(label: string, value: string) {
  const input = screen.getByRole('textbox', { name: label });
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  fireEvent.input(input, { target: input });
  return input;
}

describe('EditPropertyObjectDialog dates', () => {
  it('sends the typed calendar dates after the acceptance day is picked', async () => {
    renderDialog();
    fillControlled('Дата приёмки в эксплуатацию', '15.03.2024');
    const warranty = fillControlled('Дата окончания гарантийного срока', '15.03.2029');
    fireEvent.blur(warranty);
    fireEvent.click(screen.getByRole('button', { name: 'Календарь: Дата приёмки в эксплуатацию' }));
    expect(screen.getByText('Март 2024')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^15$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(updatePropertyObject).toHaveBeenCalledWith(
      'csrf',
      'object-1',
      expect.objectContaining({
        commissionedAt: '2024-03-15',
        warrantyEndsAt: '2029-03-15',
      }),
    );
  });
});
