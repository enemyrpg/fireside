import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { OptionCards } from './OptionCards';

const OPTIONS = [
  { id: 'a', label: 'Alpha', note: 'First' },
  { id: 'b', label: 'Beta', note: 'Second' },
  { id: 'c', label: 'Gamma', note: 'Third' },
] as const;

function Picker({ initial = 'b' }: { initial?: 'a' | 'b' | 'c' }) {
  const [value, setValue] = useState<'a' | 'b' | 'c'>(initial);
  return (
    <>
      <button type="button">Before</button>
      <OptionCards label="Letters" options={OPTIONS} value={value} onChange={setValue} />
      <button type="button">After</button>
    </>
  );
}

const radio = (name: RegExp) => screen.getByRole('radio', { name });
const checked = () =>
  screen.getAllByRole('radio').find((item) => item.getAttribute('aria-checked') === 'true');

describe('OptionCards', () => {
  it('is a named radiogroup with the chosen option checked', () => {
    render(<Picker />);
    expect(screen.getByRole('radiogroup', { name: 'Letters' })).toBeTruthy();
    expect(checked()).toBe(radio(/Beta/));
  });

  it('is one tab stop: the chosen option', async () => {
    render(<Picker />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(document.activeElement).toBe(radio(/Beta/));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
    expect(radio(/Alpha/).tabIndex).toBe(-1);
    expect(radio(/Beta/).tabIndex).toBe(0);
  });

  it('moves and chooses with the arrow keys, wrapping at the ends', async () => {
    render(<Picker />);
    const user = userEvent.setup();
    radio(/Beta/).focus();

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(radio(/Gamma/));
    expect(checked()).toBe(radio(/Gamma/));

    await user.keyboard('{ArrowDown}');
    expect(checked()).toBe(radio(/Alpha/));
    expect(document.activeElement).toBe(radio(/Alpha/));

    await user.keyboard('{ArrowLeft}');
    expect(checked()).toBe(radio(/Gamma/));

    await user.keyboard('{ArrowUp}');
    expect(checked()).toBe(radio(/Beta/));
    expect(document.activeElement).toBe(radio(/Beta/));
    expect(radio(/Beta/).tabIndex).toBe(0);
    expect(radio(/Gamma/).tabIndex).toBe(-1);
  });

  it('jumps to the first and last option with Home and End', async () => {
    render(<Picker />);
    const user = userEvent.setup();
    radio(/Beta/).focus();
    await user.keyboard('{End}');
    expect(checked()).toBe(radio(/Gamma/));
    await user.keyboard('{Home}');
    expect(checked()).toBe(radio(/Alpha/));
    expect(document.activeElement).toBe(radio(/Alpha/));
  });

  it('chooses with a click and with Space', async () => {
    render(<Picker />);
    const user = userEvent.setup();
    await user.click(radio(/Alpha/));
    expect(checked()).toBe(radio(/Alpha/));
    radio(/Gamma/).focus();
    await user.keyboard(' ');
    expect(checked()).toBe(radio(/Gamma/));
  });
});
