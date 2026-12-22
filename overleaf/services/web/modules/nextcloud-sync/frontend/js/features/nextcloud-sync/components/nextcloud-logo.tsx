export default function NextcloudLogo({ size = 20 }: { size?: number }) {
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
      <g stroke="#0082C9" strokeWidth={2.2} fill="none">
        <circle cx={4.5} cy={12} r={2.6} />
        <circle cx={12} cy={12} r={4.6} />
        <circle cx={19.5} cy={12} r={2.6} />
      </g>
    </svg>
  )
}
