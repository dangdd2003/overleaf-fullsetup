// The commands of TeX, LaTeX and the standard classes, which are not the
// project's to rename, and whose names a macro can't take.
const NAMES = `
  AA AE ActivateGenericHook AddToDocumentProperties AddToHook AddToHookNext
  AddToHookNextWithArguments AddToHookWithArguments AfterEndEnvironment Alph
  Arrowvert AtBeginDocument AtBeginEnvironment AtEndDocument
  AtEndEnvironment AtEndOfClass AtEndOfPackage BCPdata
  BeforeBeginEnvironment Big Bigg Biggl Biggm Biggr Bigl Bigm Bigr Box
  CheckCommand CheckEncodingSubset ClassError ClassInfo ClassNote
  ClassNoteNoLine ClassWarning ClassWarningNoLine ClearHookNext
  ClearHookRule CountZero CurrentFile CurrentFilePath CurrentOption DH DJ
  DebugTablesOff DebugTablesOn DeclareCommandCopy DeclareCurrentRelease
  DeclareDefaultHookRule DeclareEmphSequence DeclareEncodingSubset
  DeclareEnvironmentCopy DeclareErrorFont DeclareFixedFont
  DeclareFontEncoding DeclareFontEncodingDefaults DeclareFontFamily
  DeclareFontFamilySubstitution DeclareFontSeriesChangeRule
  DeclareFontSeriesDefault DeclareFontShape DeclareFontShapeChangeRule
  DeclareFontSubstitution DeclareHookRule DeclareKeys
  DeclareLowercaseMapping DeclareMathAccent DeclareMathAlphabet
  DeclareMathDelimiter DeclareMathRadical DeclareMathSizes DeclareMathSymbol
  DeclareMathVersion DeclareOldFontCommand DeclareOption DeclarePreloadSizes
  DeclareRelease DeclareRobustCommand DeclareSizeFunction DeclareSymbolFont
  DeclareSymbolFontAlphabet DeclareTextAccent DeclareTextAccentDefault
  DeclareTextCommand DeclareTextCommandDefault DeclareTextComposite
  DeclareTextCompositeCommand DeclareTextFontCommand DeclareTextSymbol
  DeclareTextSymbolDefault DeclareTitlecaseMapping DeclareUnicodeCharacter
  DeclareUnknownKeyHandler DeclareUppercaseMapping Delta Diamond
  DisableGenericHook DocumentMetadata Downarrow EndIncludeInRelease
  EndModuleRelease ExecuteOptions Gamma GenericError GenericInfo
  GenericWarning H Huge I IJ IeC IfClassAtLeastF IfClassAtLeastT
  IfClassAtLeastTF IfClassLoadedF IfClassLoadedT IfClassLoadedTF
  IfClassLoadedWithOptionsF IfClassLoadedWithOptionsT
  IfClassLoadedWithOptionsTF IfDocumentMetadataF IfDocumentMetadataT
  IfDocumentMetadataTF IfExplAtLeastF IfExplAtLeastT IfExplAtLeastTF
  IfFileAtLeastF IfFileAtLeastT IfFileAtLeastTF IfFileExists IfFileLoadedF
  IfFileLoadedT IfFileLoadedTF IfFontSeriesContextF IfFontSeriesContextT
  IfFontSeriesContextTF IfFormatAtLeastF IfFormatAtLeastT IfFormatAtLeastTF
  IfPDFManagementActiveF IfPDFManagementActiveT IfPDFManagementActiveTF
  IfPackageAtLeastF IfPackageAtLeastT IfPackageAtLeastTF IfPackageLoadedF
  IfPackageLoadedT IfPackageLoadedTF IfPackageLoadedWithOptionsF
  IfPackageLoadedWithOptionsT IfPackageLoadedWithOptionsTF
  IfTargetDateBefore Im IncludeInRelease InputIfFileExists Join L LARGE
  LaTeX LaTeXReleaseInfo LaTeXe Lambda Large LastDeclaredEncoding Leftarrow
  Leftrightarrow LinkTargetOff LinkTargetOn LoadClass LoadClassWithOptions
  LoadFontDefinitionFile LogDocumentProperties Longleftarrow
  Longleftrightarrow Longrightarrow MakeLinkTarget MakeRobust MessageBreak
  NG NeedsDocumentMetadata NeedsTeXFormat NewCommandCopy NewEnvironmentCopy
  NewHook NewHookWithArguments NewMirroredHookPair
  NewMirroredHookPairWithArguments NewModuleRelease NewReversedHook
  NewReversedHookWithArguments NextLinkTarget O OE Omega OptionNotUsed P
  PackageError PackageInfo PackageNote PackageNoteNoLine PackageWarning
  PackageWarningNoLine PassOptionsToClass PassOptionsToPackage Phi Pi
  PopDefaultHookLabel Pr PreviousTotalPages ProcessKeyOptions ProcessOptions
  ProvideTextCommand ProvideTextCommandDefault ProvidesClass ProvidesFile
  ProvidesPackage Psi PushDefaultHookLabel Re RecordProperties Ref Relbar
  RemoveFromHook RenewCommandCopy RenewEnvironmentCopy RequirePackage
  RequirePackageWithOptions RestoreLastSkip Rightarrow Roman S SS
  SaveLastSkip SetDefaultHookLabel SetKeys SetMathAlphabet SetSymbolFont
  ShowCommand ShowDocumentProperties ShowEnvironment ShowFloat ShowMarksAt
  Sigma T TH TeX TextOrMath TextSymbolUnavailable Theta Uparrow Updownarrow
  Upsilon UseLegacyTextSymbols UseRawInputEncoding UseTextAccent
  UseTextSymbol Vert XeTeXversion Xi a aa above abovecaptionskip
  abovedisplayshortskip abovedisplayskip abovewithdelims abstract
  abstractname accent active acute addcontentsline addpenalty address
  addtocontents addtocounter addtolength addvspace adjdemerits advance ae
  afterassignment aftergroup aleph allocationnumber allowbreak alph alpha
  alsoname amalg and angle appendix appendixname approx arabic arccos arcsin
  arctan arg array arraycolsep arrayrulewidth arraystretch arrowvert
  asciispace ast asymp atop atopwithdelims author b backmatter backslash
  badness bar baselineskip baselinestretch batchmode begin begingroup
  belowcaptionskip belowdisplayshortskip belowdisplayskip beta bezier bf
  bfseries bgroup bibcite bibdata bibindent bibitem bibliography
  bibliographystyle bibname bibstyle big bigbreak bigcap bigcirc bigcup bigg
  biggl biggm biggr bigl bigm bigodot bigoplus bigotimes bigr bigskip
  bigskipamount bigsqcup bigtriangledown bigtriangleup biguplus bigvee
  bigwedge binoppenalty bmod boldmath bordermatrix bot botfigrule botmark
  botmarks bottomfraction bowtie box boxmaxdepth brace bracevert brack break
  breve brokenpenalty buildrel bullet c cap capitalacute capitalbreve
  capitalcaron capitalcedilla capitalcircumflex capitaldieresis
  capitaldotaccent capitalgrave capitalhungarumlaut capitalmacron
  capitalnewtie capitalogonek capitalring capitaltie capitaltilde caption
  cases catcode cc cdot cdotp cdots center centering centerline chapter
  chaptermark chaptername char chardef charzero check chi choose circ circle
  citation cite clap cleaders cleardoublepage clearpage cline closein
  closeout closing clubpenalties clubpenalty clubsuit colon columnsep
  columnseprule columnwidth cong contentsline contentsname coprod copy
  copyright cos cosh cot coth count countdef counterwithin counterwithout cr
  crcr csc csname cup currentgrouplevel currentgrouptype currentiflevel d
  dag dagger dashbox dashv date day dblfigrule dblfloatpagefraction
  dblfloatsep dbltextfloatsep dbltopfraction ddag ddagger ddot ddots
  deadcycles def defaulthyphenchar defaultscriptratio
  defaultscriptscriptratio defaultskewchar deg delcode delimiter
  delimiterfactor delimitershortfall delta depth description det detokenize
  dh diamond diamondsuit dim dimen dimendef dimenzero dimexpr directlua
  discretionary displayindent displaylimits displaylines displaymath
  displaystyle displaywidowpenalty displaywidth div divide dj do document
  documentclass documentstyle dospecials dot doteq dotfill dots
  doublehyphendemerits doublerulesep downarrow dp dump edef egroup eject ell
  else em emergencystretch eminnershape emph empty emptyset emreset encl end
  endarray endcenter endcsname enddisplaymath enddocument endenumerate
  endeqnarray endequation endfilecontents endflushleft endflushright endgraf
  endgroup endinput enditemize endline endlinechar endlist endlrbox endmath
  endminipage endpicture endsloppypar endtabbing endtabular endtrivlist
  endverbatim enlargethispage enskip enspace ensuremath enumerate epsilon
  eqnarray eqno equation equiv errhelp errmessage errorcontextlines
  errorstopmode escapechar eta evensidemargin everycr everydisplay everyeof
  everyhbox everyjob everymath everypar everyvbox exhyphenpenalty exists exp
  expandafter expanded extracolsep extrafloats fam fbox fboxrule fboxsep fi
  figure figurename filbreak filecontents fill finalhyphendemerits firstmark
  firstmarks flat floatingpenalty floatpagefraction floatsep flushbottom
  flushleft flushright fmtname fmtversion fnsymbol font fontchardp
  fontcharht fontcharic fontcharwd fontdimen fontencoding fontfamily
  fontname fontseries fontseriesforce fontshape fontshapeforce fontsize
  fontsubfuzz footnote footnotemark footnoterule footnotesep footnotesize
  footnotetext footref footskip forall frac frame framebox frenchspacing
  frontmatter frown fussy futurelet gamma gcd gdef ge geq gets gg global
  globaldefs glossary glueexpr gluestretch gluestretchorder goodbreak grave
  guillemotleft guillemotright guilsinglleft guilsinglright halign hangafter
  hangindent hat hbadness hbar hbox headheight headsep heartsuit height hfil
  hfill hfilneg hfuzz hglue hideoutput hideskip hidewidth hline hoffset
  holdinginserts hom hookleftarrow hookrightarrow hphantom hrule hrulefill
  hsize hskip hspace hss ht huge hyphenation hyphenchar hyphenpenalty i
  ialign if ifcase ifcat ifcsname ifdefined ifdim ifeof iff iffalse
  iffontchar ifhbox ifhmode ifinner ifmmode ifnum ifodd iftrue ifvbox
  ifvmode ifvoid ifx ignorespaces ignorespacesafterend ij imath immediate
  impliedby implies in include includeonly indent index indexname inf infty
  input inputencodingname inputlineno insert insertpenalties int
  interactionmode interdisplaylinepenalty interfootnotelinepenalty
  interlinepenalty intextsep intop iota it item itemindent itemize itemsep
  itshape j jmath jobname joinrel jot kappa ker kern kill l label labelenumi
  labelenumii labelenumiii labelenumiv labelformat labelitemi labelitemii
  labelitemiii labelitemiv labelsep labelwidth lambda land langle language
  large lastbox lastkern lastnodetype lastpenalty lastskip lbrace lbrack
  lccode lceil ldotp ldots le leaders leadsto leavevmode left leftarrow
  lefteqn leftharpoondown leftharpoonup lefthyphenmin leftline leftmargin
  leftmargini leftmarginii leftmarginiii leftmarginiv leftmarginv
  leftmarginvi leftrightarrow leftskip legacyoldstylenums leq leqno let
  letter lfloor lg lgroup lhd lhook lim liminf limits limsup line linebreak
  linepenalty lineskip lineskiplimit linespread linethickness linewidth list
  listfigurename listfiles listoffigures listoftables listparindent
  listtablename ll llap lmoustache ln lnot log loggingall loggingoutput long
  longleftarrow longleftrightarrow longmapsto longrightarrow loop looseness
  lor lower lowercase lq lrbox luatexversion mag magstep magstephalf
  mainmatter makeatletter makeatother makebox makeglossary makeindex
  makelabel maketitle mapsto mapstochar marginpar marginparpush marginparsep
  marginparwidth mark markboth markright marks math mathaccent mathalpha
  mathbf mathbin mathcal mathchar mathchardef mathcharzero mathchoice
  mathclose mathcode mathdollar mathellipsis mathgroup mathhexbox mathinner
  mathit mathnormal mathop mathopen mathord mathpalette mathparagraph
  mathpunct mathrel mathring mathrm mathsection mathsf mathsterling
  mathstrut mathsurround mathtt mathunderscore mathversion matrix max
  maxdeadcycles maxdepth maxdimen mbox mdseries meaning medbreak medmuskip
  medskip medskipamount medspace message mho mid middle min minipage mkern
  models month moveleft moveright mp mskip mu multicolumn multiply multiput
  multispan muskip muskipdef nabla narrower natural ne nearrow neg
  negmedspace negthickspace negthinspace neq newXeTeXintercharclass
  newattribute newblock newbox newcatcodetable newcommand newcount
  newcounter newcounteralias newdimen newenvironment newfam newfont newhelp
  newif newinsert newlabel newlanguage newlength newline newlinechar
  newluabytecode newluachunkname newluacmd newluafunction newmarks newmuskip
  newpage newprotectedluacmd newread newsavebox newskip newtheorem newtie
  newtoks newwhatsit newwrite ng ni noalign noboundary nobreak nobreakdashes
  nobreakspace nocite nocorr nocorrlist noexpand nofiles noindent
  nointerlineskip nolimits nolinebreak nonfrenchspacing nonscript
  nonstopmode nonumber nopagebreak noprotrusion normalbaselines
  normalbaselineskip normalcolor normalfont normallineskip
  normallineskiplimit normalmarginpar normalsfcodes normalshape normalsize
  not notin nu null nulldelimiterspace nullfont number numberline numexpr
  nwarrow o oalign obeycr obeyedline obeyedspace obeylines obeyspaces
  oddsidemargin odot oe offinterlineskip oint ointop oldstylenums omega
  ominus omit onecolumn ooalign openin opening openout openup oplus or
  oslash otimes outer output outputpenalty oval over overbrace overfullrule
  overleftarrow overline overrightarrow overwithdelims owns pagebreak
  pagedepth pagefilllstretch pagefillstretch pagefilstretch pagegoal
  pagename pagenumbering pageref pageshrink pagestretch pagestyle pagetotal
  paperheight paperwidth par paragraph paragraphmark parallel parbox
  parfillskip parindent parsep parshape parskip part partial partname
  partopsep patterns pausing pdfcompresslevel pdfcreationdate pdffilesize
  pdfgentounicode pdfglyphtounicode pdfinfo pdfliteral pdfmapfile
  pdfminorversion pdfobj pdfoutput pdfpageheight pdfpagewidth pdfstrcmp
  pdftexversion penalty perp phantom phi pi picture pm pmatrix pmb pmod
  poptabs postdisplaypenalty pounds prec preceq predisplaypenalty
  predisplaysize prefacename pretolerance prevdepth prevgraf prime prod
  propto protect protected providecommand ps psi pushtabs put qbezier
  qbeziermax qquad quad quotation quote quotedblbase quotesinglbase r
  radical raggetexgpttom raggedleft raggedright raise raisebox rangle rbrace
  rbrack rceil read readline ref refname refstepcounter relax relbar
  relpenalty removelastskip renewcommand renewenvironment repeat
  requestedLaTeXdate restorecr reversemarginpar rfloor rgroup rhd rho rhook
  right rightarrow rightharpoondown rightharpoonup righthyphenmin
  rightleftharpoons rightline rightmargin rightskip rlap rm rmfamily
  rmoustache roman romannumeral root rootbox rq rule samepage savebox
  savingvdiscards sb sbox sc scantokens scriptfont scriptscriptfont
  scriptscriptstyle scriptsize scriptspace scriptstyle scrollmode scshape
  searrow sec secdef section sectionmark seename selectfont seriesdefault
  setattribute setbox setcounter setlanguage setlength setminus
  setrangecatcode settodepth settoheight settowidth sf sfcode sffamily sharp
  shipout shortstack show showbox showboxbreadth showboxdepth showgroups
  showhyphens showifs showlists showoutput showoverfull showthe showtokens
  sigma signature sim simeq sin sinh skew skewchar skip skipdef skipzero sl
  slash sloppy sloppypar slshape small smallbreak smallint smallskip
  smallskipamount smash smile sp space spacefactor spaceskip spadesuit span
  special splitbotmark splitfirstmark splitmaxdepth splittopskip sqcap sqcup
  sqrt sqsubset sqsubseteq sqsupset sqsupseteq ss sscdefault sscshape
  stackrel star stepcounter stockheight stockwidth stop storedpar stretch
  string strut strutbox subparagraph subparagraphmark subsection
  subsectionmark subset subseteq subsubsection subsubsectionmark succ succeq
  sum sup suppressfloats supset supseteq surd swarrow swdefault swshape
  symbol t tabbing tabbingsep tabcolsep table tablename tableofcontents
  tabskip tabular tabularnewline tan tanh tau textacutedbl
  textascendercompwordmark textasciiacute textasciibreve textasciicaron
  textasciicircum textasciidieresis textasciigrave textasciimacron
  textasciitilde textasteriskcentered textbackslash textbaht textbar
  textbardbl textbf textbigcircle textblank textborn textbraceleft
  textbraceright textbrokenbar textbullet textcapitalcompwordmark
  textcelsius textcent textcentoldstyle textcircled textcircledP
  textcolonmonetary textcommaabove textcommabelow textcompsubstdefault
  textcompwordmark textcopyleft textcopyright textcurrency textdagger
  textdaggerdbl textdblhyphen textdblhyphenchar textdegree textdied
  textdiscount textdiv textdivorced textdollar textdollaroldstyle textdong
  textdownarrow texteightoldstyle textellipsis textemdash textendash
  textestimated texteuro textexclamdown textfiveoldstyle textfloatsep
  textflorin textfont textfouroldstyle textfraction textfractionsolidus
  textgravedbl textgreater textguarani textheight textinterrobang
  textinterrobangdown textit textlangle textlbrackdbl textleaf textleftarrow
  textlegacyasteriskcentered textlegacybardbl textlegacybullet
  textlegacydagger textlegacydaggerdbl textlegacyparagraph
  textlegacyperiodcentered textlegacysection textless textlira textlnot
  textlquill textmarried textmd textmho textminus textmu textmusicalnote
  textnaira textnineoldstyle textnormal textnumero textohm textonehalf
  textoneoldstyle textonequarter textonesuperior textopenbullet
  textordfeminine textordmasculine textparagraph textperiodcentered
  textpertenthousand textperthousand textpeso textpilcrow textpm
  textquestiondown textquotedbl textquotedblleft textquotedblright
  textquoteleft textquoteright textquotesingle textquotestraightbase
  textquotestraightdblbase textrangle textrbrackdbl textrecipe
  textreferencemark textregistered textrightarrow textrm textrquill textsc
  textsection textservicemark textsevenoldstyle textsf textsixoldstyle
  textsl textssc textsterling textstyle textsubscript textsuperscript
  textsurd textsw textthreeoldstyle textthreequarters
  textthreequartersemdash textthreesuperior texttildelow texttimes
  texttrademark texttt texttwelveudash texttwooldstyle texttwosuperior
  textulc textunderscore textup textuparrow textvisiblespace textwidth
  textwon textyen textzerooldstyle th thanks the thebibliography thechapter
  theenumi theenumii theenumiii theenumiv theequation thefigure thefootnote
  theindex thempfn thempfootnote thepage theparagraph thepart thesection
  thesubparagraph thesubsection thesubsubsection theta thetable thicklines
  thickmuskip thickspace thinlines thinmuskip thinspace thispagestyle tilde
  time times tiny title titlepage tmspace to today toks toksdef tokszero
  tolerance top topfigrule topfraction topmargin topmark topsep topskip
  totalheight tracingall tracingassigns tracingcommands tracingfonts
  tracinggroups tracingifs tracinglostchars tracingmacros tracingnone
  tracingonline tracingoutput tracingpages tracingparagraphs tracingrestores
  tracingstacklevels tracingstats triangle triangleleft triangleright
  trivlist tt ttfamily twocolumn typein typeout u uccode uchyph ulcdefault
  ulcshape unboldmath underbar underbrace underline unexpanded unhbox
  unhcopy unicoderead unitlength unkern unless unlhd unpenalty unrhd
  unsetattribute unskip unvbox unvcopy uparrow updownarrow uplus uppercase
  upshape upsilon usebox usecounter usefont usepackage v vadjust valign
  value varepsilon varphi varpi varrho varsigma vartheta vbadness vbox
  vcenter vdash vdots vec vector vee verb verbatim verbvisiblespace verse
  vert vfil vfill vfilneg vfuzz vglue vline voffset vphantom vrule vsize
  vskip vspace vsplit vss vtop wd wedge widehat widetilde widowpenalties
  widowpenalty width wlog wp wr write x xdef xi xleaders xspaceskip y year
  zeta
`

export const KERNEL_COMMANDS = new Set(
  NAMES.trim()
    .split(/\s+/)
    .map(name => `\\${name}`)
)
