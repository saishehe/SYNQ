export function Problem({ message }: { message: string | undefined }) {
  return message ? <p role="alert" className="text-bad">{message}</p> : null;
}
