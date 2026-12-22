export default function GitlabLogo({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 21.5 3.2 12.7l2.4-7.4 2.6 7.4h8.6l2.6-7.4 2.4 7.4z" fill="#E24329" />
      <path d="M12 21.5 8.8 12.7h6.4z" fill="#FC6D26" />
    </svg>
  )
}
