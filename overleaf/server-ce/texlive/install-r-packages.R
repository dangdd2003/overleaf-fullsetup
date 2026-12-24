#!/usr/bin/env Rscript

# Adds the R packages that Dockerfile.texlive-base does not install from Ubuntu,
# from the CRAN of the release's time, so that they fit its version of R and its
# packages. Those that CRAN did not have that day are left out

wanted <- scan(what="", quiet=TRUE, text="
    actuar ADGofTest admisc agricolae agridat alabama AlgDesign alr4 AmesHousing anytime
    apaTables armadillo4r arsenal ash AsioHeaders askpass astsa audio automap babynames BAS
    bayesplot bayestestR BB bdsmatrix beepr Benchmarking BEST betareg BH bib2df bibtex bigD
    blavaan BMA bookdown brio brms broom.helpers BSDA bslib BWStest cachem calculus callr cards
    cardx caretEnsemble cartogram CDM changepoint chromote circlize CircStats circular classInt
    clipr clock cmna cobalt cobs collapse cols4all commonmark compareGroups compositions
    CompQuadForm conflicted conquer copula correlation corrgram corrplot cowplot coxme coxphw
    cpm cpp11 cpp4r crs cvar CVXR DAAG data.tree datawizard dbscan dcurver DeclareDesign
    demography dendextend DEoptim Deriv derivmkts DescTools dfoptim DHARMa diagram DiagrammeR
    DiagrammeRsvg dials DiceDesign did diffobj directlabels distributional dlm doBy DoE.base
    dslabs dtplyr dygraphs earth Ecdat Ecfun economiccomplexity ecp effectsize effsize ellipsis
    emmeans enhancer EnvStats epiDisplay equatiomatic errors estimatr evgam evir Exact
    exactRankTests extrafont extrafontdb extRemes ez fable fabletools fabricatr factoextra fansi
    faraway farver fastGHQuad fastmap fda fdapace fdrtool fds fdth feasts fftwtools fitdistrplus
    fivethirtyeight fixest flexmix flexsurv flextable FNN fontawesome fontBitstreamVera
    fontLiberation fontquiver forecast formattable fpp2 fpp3 fracdiff FrF2 frontier fs ftExtra
    ftsa furrr future.apply gamlss gamlss.data gamlss.dist gamm4 gapminder gargle GauPro gbRd
    gbutils GDINA gdtools GeneNet generics GenSA geojsonsf geometries geometry geomtextpath geoR
    gfonts ggalluvial GGally gganimate ggbeeswarm ggcorrplot ggdist ggeffects ggExtra ggforce
    ggfortify ggh4x gghighlight ggmap ggmosaic ggnewscale ggplot2movies ggplotify ggpmisc
    ggpointdensity ggpubr ggraph ggrastr ggrepel ggridges ggsci ggside ggsignif ggstatsplot
    ggtern ggtext ggthemes ggvenn ggwordcloud glasso glassoFast gld glm2 glmmTMB gmm gmp
    googledrive googlesheets4 GPArotation GPfit gridGraphics gridSVG gridtext grImport grImport2
    gsDesign gstat gsubfn gt gtExtras gtsummary hablar handlr hardhat hdrcde here highcharter
    highlight HMDHFDplus hrbrthemes HSAUR2 humaniformat huxtable ibdreg ICS ICSOutlier ids infer
    InformationValue insight interp IQCC ISLR ISLR2 ismev isoband itertools itsmr ivreg janitor
    JointAI jomo jpeg jquerylib jsonify juicyjuice JuliaCall kableExtra kedd KFAS kknn klaR
    km.ci KMsurv knitcitations ks kSamples labelled Lahman LaplacesDemon lars later latex2exp
    latexpdf lavaanPlot lbfgs leafem leafgl leaflegend leaflet leaflet.providers leafsync lemon
    lfe lhs libcoin lifecycle lightgbm linprog lintr litedown lm.beta lmom Lmoments locfit
    locpol logger lomb longitudinal loo lpSolveAPI lqmm lsoda lsr ltm lwgeom magic magick
    maptiles maptools marginaleffects margins mathjaxr maxstat MBESS mc2d mcmcse mco memisc
    MEMSS merTools meta metabook metadat metafor metasens MetBrewer mets mice micEcon
    micEconIndex microbenchmark mirai mirt mistat mitml mitools mixopt mlr3 modeldata modelenv
    modelr modelsummary moderndive moments mondate mosaic mosaicData mstate MTS muhaz
    multcompView multicool multitaper MuMIn MVN naivebayes naniar nanonext nanotime netmeta
    network networkD3 nls2 nlstools nonlinearTseries nonnest2 norm2 np NPCDTools nycflights13
    officedown officer ompr ompr.roi openair openintro OpenMx openxlsx optextras optimx ordinal
    otel outliers oz packcircles pagedown paletteer palmerpenguins pan pander papaja parallelly
    parameters parsnip party partykit patchwork PBSmapping pcaPP pdfCluster pec pegas
    performance PerformanceAnalytics pixmap pkgbuild pkgload pkgmaker PKPDmodels plm plogr
    plot3D plot3Drgl plotmo pls PMCMRplus polycor polynom popbio PortfolioAnalytics posterdown
    posterior pracma prismatic pROC processx progressr promises prophet proxy ps pseudo pso
    pspline psychTools Publish pwr PwrGSD pyramid qcc qgraph qicharts2 qs2 qualityTools quanteda
    questionr QuickJSR r2rtf ragg rainbow randomForestSRC randomizeR randomizr randtests ranger
    rapidjsonr rappdirs rbibutils Rcgmin RcppCCTZ RcppDate RcppParallel RcppProgress rdd
    rddtools Rdpack rdrobust reactable reactR RefManageR reformulas relaimpo rematch2
    reporttools reprex resampledata ResourceSelection reticulate rex RGraphics RHRV rio
    riskRegression Rlinsolve rmarkdown rmeta rmgarch Rmpfr robustlmm ROI ROI.plugin.glpk
    ROI.plugin.quadprog ROI.plugin.symphony ROOPSD rootSolve rpart.plot rpf rrcov rsample rsm
    rstan rstanarm rstantools rstatix rstpm2 rsvg rticles Rtsne Rttf2pt1 rugarch rvest Rvmmin
    rworldmap Ryacas s2 S7 sampleSelection sass scico sde selectr SemiPar semPlot sensemakr
    servr sessioninfo setRNG sf sfcr sfd sfheaders showtext SimDesign simputation simr SixSigma
    sjlabelled sjmisc sjPlot sjstats skimr Sleuth2 Sleuth3 slider SMPracticals snakecase
    soiltexture sommer spacesXYZ sparsevctrs spatialreg spatstat.core spatstat.explore
    spatstat.geom spatstat.linnet spatstat.model spatstat.random spatstat.sparse spatstat.univar
    spData sphet splines2 splitfngr splm sqldf SQUAREM StanHeaders stargazer stars Stat2Data
    statnet.common statsExpressions stringdist stringfish styler summarytools SuppDists
    survminer survMisc survRM2 svglite symbols synthdid sys systemfit systemfonts table1
    tableone tables tailor TAM tensorA terra texreg textdata textshaping tidybayes tidygraph
    tidylog tidymodels tidyquant tidytext tidyverse timechange timereg tinytable tinytex tis
    tmap tmaptools tmvnsim topicmodels treemap treemapify tsibble tufte tune tzdb ucminf umap
    units UpSetR UsingR V8 validate vars vctrs VennDiagram VIM VineCopula visdat visNetwork
    vroom waldo warp waveslim wavethresh webshot webshot2 websocket WeightIt wesanderson whisker
    widgetframe wk wooldridge wordcloud2 workflows workflowsets writexl WRS2 xaringan xfun
    xgboost xlsx xlsxjars yardstick yuima yyjsonr zeallot zip ztable
")

snapshots <- c(bionic="2018-10-01", focal="2020-07-24", jammy="2022-06-17",
               noble="2024-03-16", resolute="2026-06-25")
release <- sub("^VERSION_CODENAME=", "",
               grep("^VERSION_CODENAME=", readLines("/etc/os-release"), value=TRUE))
# Built packages for this release where the server has them, else their source
options(repos=c(CRAN=sprintf("https://packagemanager.posit.co/cran/__linux__/%s/%s",
                             release, snapshots[[release]])),
        HTTPUserAgent=sprintf("R/%s R (%s)", getRversion(),
                              paste(getRversion(), R.version$platform, R.version$arch,
                                    R.version$os)),
        Ncpus=parallel::detectCores(), timeout=600)
site <- "/usr/local/lib/R/site-library"

available <- available.packages()
new <- setdiff(intersect(wanted, rownames(available)), rownames(installed.packages()))
needed <- unique(unlist(tools::package_dependencies(new, available, recursive=TRUE)))
# Packages of Ubuntu that they use may be older than they need
outdated <- intersect(needed, rownames(old.packages(available=available)))
new <- union(new, setdiff(intersect(needed, rownames(available)), rownames(installed.packages())))

# R downloads one at a time, so all of them are downloaded before
folder <- tempfile("packages")
dir.create(folder)
invisible(parallel::mclapply(c(outdated, new), function(package) {
    for (attempt in 1:3) {
        done <- try(download.packages(package, folder, available=available, quiet=TRUE))
        if (is.matrix(done) && nrow(done) == 1) break
    }
}, mc.cores=16, mc.preschedule=FALSE))
available[, "Repository"] <- paste0("file://", folder)
install.packages(c(outdated, new), lib=site, available=available)

# Not all of them can be built on every platform, but a document needs these
missing <- setdiff(new, rownames(installed.packages()))
if (length(missing)) message("Not installed: ", paste(missing, collapse=" "))
for (package in c("knitr", "rmarkdown", "kableExtra")) loadNamespace(package)
