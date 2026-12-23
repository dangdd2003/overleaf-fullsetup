import { ListFooter } from '@/shared/components/admin-panel'

type Props = {
  id: string
  page: number
  total: number
  limit: number
  onPageChange: (page: number) => void
  onLimitChange: (limit: number) => void
  disabled?: boolean
}

// Pager and page size for the credit lists
export default function CreditTablePagination({
  id,
  page,
  total,
  limit,
  onPageChange,
  onLimitChange,
  disabled,
}: Props) {
  const pages = Math.max(1, Math.ceil(total / limit))
  const current = Math.min(page, pages)
  return (
    <ListFooter
      id={id}
      total={total}
      page={current}
      totalPages={pages}
      disabled={disabled}
      onPageChange={onPageChange}
      pageSize={limit}
      onPageSizeChange={onLimitChange}
    />
  )
}
