const unavailable = (): never => {
  throw new Error('msrcrypto non è incluso in questa build');
};

export const subtle = { digest: unavailable };
export default { subtle };
