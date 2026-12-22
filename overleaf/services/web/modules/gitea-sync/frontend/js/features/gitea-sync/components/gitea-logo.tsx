export default function GiteaLogo({ size = 20 }: { size?: number }) {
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
      <path d="M3.5 9.5h13.5v4.5a5 5 0 0 1-5 5h-3.5a5 5 0 0 1-5-5z" fill="#609926" />
      <path d="M17 10.5h1.2a2.3 2.3 0 0 1 0 4.6H17" stroke="#609926" strokeWidth="1.8" />
      <path d="M7 4.5c0 1.2 1 1.4 1 2.6M11 4.5c0 1.2 1 1.4 1 2.6" stroke="#609926" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}
