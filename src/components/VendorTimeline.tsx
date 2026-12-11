import TimelineBand from './TimelineBand';
import type { TimelineEvent } from '../types';

interface Props {
  vendorName: string;
  founded: string;
  events: TimelineEvent[];
}

export default function VendorTimeline({ vendorName, founded, events }: Props) {
  return (
    <TimelineBand
      events={events}
      eyebrow="时间线"
      title="大事记"
      meta={`${founded} 年至今 · 共 ${events.length} 条`}
      ariaLabel={`${vendorName} 大事记时间线`}
      emptyText="暂无已整理的发布记录。采集到官方公告或文档后会在此展示。"
    />
  );
}
