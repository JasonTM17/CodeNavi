package vn.codenavi.architecture

import com.tngtech.archunit.core.importer.ClassFileImporter
import com.tngtech.archunit.core.importer.ImportOption
import com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses
import com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test

/**
 * Enforces ADR 0009 + ADR 0015 v2 + Phase 35 boundaries (TC-35).
 */
class ArchitectureBoundaryTest {
    private val classes = ClassFileImporter()
        .withImportOption(ImportOption.DoNotIncludeTests())
        .importPackages("vn.codenavi")

    @Test
    fun `domain layer must stay pure without Spring SQL or JDBC`() {
        val rule = noClasses()
            .that().resideInAPackage("..domain..")
            .should().dependOnClassesThat()
            .resideInAnyPackage(
                "org.springframework..",
                "java.sql..",
                "javax.sql..",
                "org.jooq..",
                "jakarta.servlet..",
            )
        rule.check(classes)
    }

    @Test
    fun `controllers must never depend on infrastructure or repository packages`() {
        val rule = noClasses()
            .that().resideInAPackage("..controller..")
            .should().dependOnClassesThat()
            .resideInAnyPackage("..infrastructure..", "..repository..")
        rule.check(classes)
    }

    @Test
    fun `zero JPA Hibernate or MongoDB driver usage allowed`() {
        val rule = noClasses()
            .should().dependOnClassesThat()
            .resideInAnyPackage(
                "jakarta.persistence..",
                "javax.persistence..",
                "org.hibernate..",
                "com.mongodb..",
                "org.springframework.data.mongodb..",
            )
        rule.check(classes)
    }

    @Test
    fun `no cyclic dependencies across top level modules`() {
        slices().matching("vn.codenavi.(*)..")
            .should().beFreeOfCycles()
            .check(classes)
    }

    @Test
    fun `cross module calls may only target api packages`() {
        val modules = listOf(
            "audit", "identity", "catalog", "authoring", "submission",
            "judging", "game", "contest", "leaderboard", "tutor",
        )
        for (mod in modules) {
            noClasses()
                .that().resideOutsideOfPackages("vn.codenavi.$mod..", "vn.codenavi.app..")
                .should().dependOnClassesThat()
                .resideInAnyPackage(
                    "vn.codenavi.$mod.infrastructure..",
                    "vn.codenavi.$mod.repository..",
                    "vn.codenavi.$mod.service..",
                    "vn.codenavi.$mod.controller..",
                )
                .allowEmptyShould(true)
                .check(classes)
        }
    }

    @Test
    fun `negative fixture proves ArchUnit detects forbidden controller to infrastructure access`() {
        val badClasses = ClassFileImporter().importClasses(
            BadFixtureController::class.java,
            FakeForbiddenInfra::class.java,
        )
        val rule = noClasses()
            .that().resideInAPackage("..architecture..")
            .and().haveSimpleNameEndingWith("Controller")
            .should().dependOnClassesThat().haveSimpleNameEndingWith("Infra")
        assertThatThrownBy { rule.check(badClasses) }.isInstanceOf(AssertionError::class.java)
        assertThat(classes.size).isGreaterThan(20)
    }

    @Test
    fun `negative fixture proves ArchUnit detects cross-module repository import`() {
        val badClasses = ClassFileImporter().importClasses(
            BadCrossModuleCaller::class.java,
            FakeForeignRepository::class.java,
        )
        val rule = noClasses()
            .that().haveSimpleName("BadCrossModuleCaller")
            .should().dependOnClassesThat().haveSimpleNameEndingWith("Repository")
        assertThatThrownBy { rule.check(badClasses) }.isInstanceOf(AssertionError::class.java)
    }

    class FakeForbiddenInfra
    class BadFixtureController {
        @Suppress("unused")
        val leak = FakeForbiddenInfra()
    }
    class FakeForeignRepository
    class BadCrossModuleCaller {
        @Suppress("unused")
        val leak = FakeForeignRepository()
    }
}
