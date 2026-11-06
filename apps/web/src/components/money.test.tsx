import { MINUS_SIGN } from '@facilitoo/i18n';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HideValuesProvider } from '../lib/hide-values';
import { useHideValues } from '../lib/hide-values-context';
import { Amount } from './money';

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
});

function Toggle() {
  const { toggle } = useHideValues();
  return (
    <button type="button" onClick={toggle}>
      toggle
    </button>
  );
}

describe('Amount', () => {
  it('signs incoming money in positive and keeps expenses in ink with a real minus', () => {
    render(
      <>
        <Amount cents={320000} signed />
        <Amount cents={-8990} signed />
      </>,
    );
    const incoming = screen.getByText(/3\.200,00/);
    expect(incoming.textContent).toMatch(/^\+/);
    expect(incoming.className).toContain('text-positive');
    const outgoing = screen.getByText(/89,90/);
    expect(outgoing.textContent?.startsWith(MINUS_SIGN)).toBe(true);
    expect(outgoing.className).toContain('text-ink');
  });

  it('hides values everywhere and remembers the choice on this device', () => {
    render(
      <HideValuesProvider>
        <Amount cents={-8990} signed />
        <Toggle />
      </HideValuesProvider>,
    );
    fireEvent.click(screen.getByText('toggle'));
    expect(screen.queryByText(/89,90/)).toBeNull();
    expect(screen.getByText(/R\$/).textContent).not.toMatch(/\d/);
    expect(localStorage.getItem('facilitoo:hide-values')).toBe('1');
  });
});
