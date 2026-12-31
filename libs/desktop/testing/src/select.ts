import { fireEvent, within } from '@testing-library/react';

export function chooseOption(trigger: HTMLElement, name: string | RegExp) {
  fireEvent.pointerDown(trigger, {
    button: 0,
    pointerType: 'mouse',
    ctrlKey: false,
  });
  fireEvent.click(trigger);
  const list = document.getElementById(
    trigger.getAttribute('aria-controls') ?? '',
  );
  if (!list) throw new Error('Select did not open its listbox');
  fireEvent.click(within(list).getByRole('option', { name }));
}
