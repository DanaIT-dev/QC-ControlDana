import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarDateField } from '../components/calendar-date-field';

afterEach(() => {
  cleanup();
});

function ControlledField({
  label,
  onChange,
}: {
  label: string;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState('');
  return (
    <CalendarDateField
      id={label}
      label={label}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe('CalendarDateField', () => {
  it('opens the typed month when the parent value has not been committed yet', () => {
    const onChange = vi.fn();
    render(<ControlledField label="Дата приёмки в эксплуатацию" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Дата приёмки в эксплуатацию'), {
      target: { value: '15.03.2024' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Календарь: Дата приёмки в эксплуатацию' }));

    expect(screen.getByText('Март 2024')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '15', exact: true }));
    expect(onChange).toHaveBeenCalledWith('2024-03-15');
    expect(screen.getByLabelText('Дата приёмки в эксплуатацию')).toHaveValue('15.03.2024');
  });

  it('commits the DOM value on blur', () => {
    const onChange = vi.fn();
    render(
      <CalendarDateField
        id="warranty"
        label="Дата окончания гарантийного срока"
        value=""
        onChange={onChange}
      />,
    );
    const input = screen.getByLabelText('Дата окончания гарантийного срока');
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    valueSetter?.call(input, '15.03.2029');
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith('2029-03-15');
  });
});
