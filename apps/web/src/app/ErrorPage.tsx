import { isRouteErrorResponse, useRouteError } from 'react-router';

export function NotFoundPage() {
  return <Message title="Page not found" text="Check the address, or go back to the home page." />;
}

export function ErrorPage() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  return <Message title="This page could not be shown" text="Reload to try again." />;
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div className="grid flex-1 place-content-center gap-4 p-8">
      <h1 className="display text-4xl">{title}</h1>
      <p className="text-muted">{text}</p>
      <a href="/" className="w-fit border-b border-ember py-1">Go to home</a>
    </div>
  );
}
