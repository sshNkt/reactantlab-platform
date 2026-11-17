export function PageTitle({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <h1 id={id} className="text-h1 text-ink">
      {children}
    </h1>
  )
}
