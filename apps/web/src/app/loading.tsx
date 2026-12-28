import React from "react";
import {
  KpiStripSkeleton,
  PageHeaderSkeleton,
  TableCardSkeleton,
} from "@/components/Skeleton";

export default function GlobalLoading() {
  return (
    <div className="space-y-6" aria-label="Loading workspace view">
      <PageHeaderSkeleton />
      <KpiStripSkeleton cols={4} />
      <TableCardSkeleton rows={5} cols={5} />
    </div>
  );
}
