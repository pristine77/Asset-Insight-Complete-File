import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '../context/ThemeContext';
import ListNumberBadge from './ListNumberBadge';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

it('shows the 1-based number and reads "N of M" to screen readers', async () => {
  await render(
    <ThemeProvider>
      <ListNumberBadge index={2} total={15} />
    </ThemeProvider>
  );
  expect(screen.getByText('3')).toBeTruthy();
  expect(screen.getByLabelText('3 of 15')).toBeTruthy();
});
