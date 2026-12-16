import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Users, GraduationCap, LayoutDashboard, Shield } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { requireAdminDataPage } from "@/lib/admin-access";

export default async function AdminDashboardPage() {
  // Read-only aggregate counts: research scientists see this overview too, and
  // every quick link below leads to a read-only data page they may open.
  await requireAdminDataPage();

  const [students, teachers, admins, classes] = await Promise.all([
    prisma.user.count({ where: { role: "STUDENT" } }),
    prisma.user.count({ where: { role: "TEACHER" } }),
    prisma.user.count({ where: { role: "ADMIN" } }),
    prisma.class.count(),
  ]);

  return (
    <div className="p-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight">Admin Overview</h1>
        <p className="text-muted-foreground mt-1">
          System statistics and overview.
        </p>
      </div>

      <div className="mb-6 flex flex-wrap gap-3">
        <Button asChild>
          <Link href="/admin/students">Student timeline</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/admin/classes">Class statistics</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/admin/usage">Student usage records</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/admin/resource-engagement">
            Learning resource engagement
          </Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/admin/quizzes">Teacher quizzes & pool</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/admin/simulations">Simulations</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/admin/research-export">Export research data</Link>
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total Students
            </CardTitle>
            <GraduationCap className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{students}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total Teachers
            </CardTitle>
            <Users className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{teachers}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total Admins
            </CardTitle>
            <Shield className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{admins}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total Classes
            </CardTitle>
            <LayoutDashboard className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{classes}</div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
