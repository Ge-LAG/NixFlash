import '@testing-library/jest-dom/vitest';

// Tests that exercise the French workflow should not depend on the CI runner locale.
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('fr-FR');
});
afterEach(() => { vi.restoreAllMocks(); });
