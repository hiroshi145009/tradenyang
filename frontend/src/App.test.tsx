import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { App } from './App';

test('shows the mock agent status', () => {
  expect(renderToStaticMarkup(<App />)).toContain('Mock · 모의 실행');
});
