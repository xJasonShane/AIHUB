import {
  ArrowRight,
  Calendar,
  Cpu,
  ExternalLink,
  Info,
  Layers,
} from 'lucide-react';

interface IconProps {
  className?: string;
}

export function ExternalLinkIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return <ExternalLink className={className} />;
}

export function ArrowRightIcon({ className = 'h-4 w-4' }: IconProps) {
  return <ArrowRight className={className} />;
}

export function CalendarIcon({ className = 'h-4 w-4' }: IconProps) {
  return <Calendar className={className} />;
}

export function CpuIcon({ className = 'h-4 w-4' }: IconProps) {
  return <Cpu className={className} />;
}

export function LayersIcon({ className = 'h-4 w-4' }: IconProps) {
  return <Layers className={className} />;
}

export function InfoIcon({ className = 'h-4 w-4' }: IconProps) {
  return <Info className={className} />;
}
