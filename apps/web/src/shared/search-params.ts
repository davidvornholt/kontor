// A page's query string as Next.js hands it to the page.
export type SearchParams = Readonly<
  Record<string, string | ReadonlyArray<string> | undefined>
>;
