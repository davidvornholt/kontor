import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MoreInSearch } from './more-in-search';

describe('MoreInSearch', () => {
  it('says the list is cut short and links the search that finds the rest', () => {
    const markup = renderToStaticMarkup(
      <MoreInSearch text="paypal" from="2025-11-17" />,
    );
    expect(markup).toContain('Showing the newest 100.');
    expect(markup).toContain(
      'href="/bookings?text=paypal&amp;from=2025-11-17"',
    );
    expect(markup).toContain('Search every PayPal booking since');
  });
});
