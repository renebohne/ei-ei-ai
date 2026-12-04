declare module 'hersheytext/hersheytext.min.json' {
  const fonts: Record<
    string,
    {
      name: string;
      chars: Array<{ d: string; o: number } | null>;
    }
  >;
  export default fonts;
}
