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

type Letter = 'a' | 'b' | 'c';

function Picker({
  initial = 'b',
  activation = 'automatic',
  refuse = false,
}: {
  initial?: Letter;
  activation?: 'automatic' | 'manual';
  /** `onChange` refuses every change, as the number format card does while it saves. */
  refuse?: boolean;
}) {
  const [value, setValue] = useState<Letter>(initial);
  return (
    <>
      <button type="button">Before</button>
      <OptionCards
        label="Letters"
        options={OPTIONS}
        value={value}
        activation={activation}
        onChange={(id) => {
          if (refuse) return false;
          setValue(id);
          return true;
        }}
      />
      <button type="button">After</button>
    </>
  );
}

const radio = (name: RegExp) => screen.getByRole('radio', { name });
const checked = () =>
  screen.getAllByRole('radio').find((item) => item.getAttribute('aria-checked') === 'true');

describe('OptionCards, automatic activation (default)', () => {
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

describe('OptionCards, automatic activation, refused change', () => {
  it('keeps focus on the chosen option when onChange refuses', async () => {
    render(<Picker refuse />);
    const user = userEvent.setup();
    radio(/Beta/).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(radio(/Beta/));
    expect(checked()).toBe(radio(/Beta/));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(radio(/Beta/));
  });
});

describe('OptionCards, manual activation', () => {
  it('moves focus with the arrow keys, Home and End, without choosing', async () => {
    render(<Picker activation="manual" />);
    const user = userEvent.setup();
    radio(/Beta/).focus();

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(radio(/Gamma/));
    expect(checked()).toBe(radio(/Beta/));
    // The tab stop follows focus while it is in the group.
    expect(radio(/Gamma/).tabIndex).toBe(0);
    expect(radio(/Beta/).tabIndex).toBe(-1);

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(radio(/Alpha/));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(radio(/Gamma/));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(radio(/Beta/));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(radio(/Alpha/));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(radio(/Gamma/));
    expect(checked()).toBe(radio(/Beta/));
  });

  it('chooses with Space, Enter or a click', async () => {
    render(<Picker activation="manual" />);
    const user = userEvent.setup();
    radio(/Beta/).focus();
    await user.keyboard('{ArrowRight}');
    await user.keyboard(' ');
    expect(checked()).toBe(radio(/Gamma/));
    await user.keyboard('{Home}');
    await user.keyboard('{Enter}');
    expect(checked()).toBe(radio(/Alpha/));
    await user.click(radio(/Beta/));
    expect(checked()).toBe(radio(/Beta/));
  });

  it('makes the chosen option the tab stop again once focus leaves', async () => {
    render(<Picker activation="manual" />);
    const user = userEvent.setup();
    radio(/Beta/).focus();
    await user.keyboard('{ArrowRight}');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
    expect(radio(/Beta/).tabIndex).toBe(0);
    expect(radio(/Gamma/).tabIndex).toBe(-1);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(radio(/Beta/));
  });
});
