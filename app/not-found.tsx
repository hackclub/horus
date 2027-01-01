import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { PageWrapper } from "@/components/page-template";
import { PageDescription, PageHeader } from "@/components/text-types";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function NotFound() {
  return (
    <PageWrapper variant="center">
      <PageHeader center title={"404 🥀"} breadcrumb={"NOT FOUND"}>
        <PageDescription>So uh, this is awkward...</PageDescription>
        <Link href="/" className={cn(buttonVariants(), "max-w-28 text-md p-4")}>
          <ArrowLeft size={12} />
          Home
        </Link>
      </PageHeader>
    </PageWrapper>
  );
}
